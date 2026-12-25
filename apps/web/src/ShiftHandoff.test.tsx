import type { CareRequest, DaySummary, HandoffCorrection, Patient, PatientDaySummary } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from './App';
import { stubSignedInFetch } from './staff-test-fetch';

const currentDate = '2026-11-25';
const patient: Patient = {
  id: 'patient-1', name: 'Alex Rivera', username: 'alex.rivera', version: 1, archivedAt: null, medicationWindow: null,
};
const correction: HandoffCorrection = {
  id: 'correction-1', patientId: patient.id, patientName: patient.name, dayDate: '2026-11-24', obligationId: 'dose-1',
  medicationName: 'Fictional medication', strengthForm: 'Example form', ordinal: 2, recordedAt: '2026-11-25T09:00:00Z',
  previousStatus: 'given', previousOccurredAt: '2026-11-25T06:00:00Z', status: 'missed', occurredAt: null,
};
const settings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const reviewDay: DaySummary = {
  date: currentDate, timezone: settings.timezone, scheduleStatus: 'needs-review', needsRefresh: false,
  obligations: [], scheduledCarryovers: [], receivedAdministrations: [],
};
const message: CareRequest = {
  id: 'assigned', patientName: patient.name, createdAt: '2026-11-25T06:00:00Z', status: 'in-progress',
  message: 'Can we talk?', recipient: { id: 'current-staff', name: 'Test Doctor', jobTitle: 'Doctor' },
};
const dateAfterMidnight = '2026-11-26';
const draftPatient = { ...patient, id: 'draft', name: 'Draft patient' };
const missingPatient = { ...patient, id: 'missing', name: 'Patient without a day' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-25T10:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup(initialPath: string, failRequests = false, patients = [patient]) {
  let timezone = settings.timezone;
  const requests = vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    if (path === '/api/staff/requests') return Response.json([]);
    if (path === '/api/clinic-settings') return Response.json({ ...settings, timezone });
    if (path === '/api/patients') return Response.json(patients);
    if (path === '/api/patient-day-summaries?date=' + currentDate) return Response.json([{ patientId: patient.id, day: reviewDay }]);
    if (path === '/api/patient-day-summaries?date=' + dateAfterMidnight) return Response.json([
      { patientId: patient.id, day: { ...reviewDay, date: dateAfterMidnight } },
      { patientId: missingPatient.id, issue: 'No schedule yet' },
      { patientId: draftPatient.id, day: { ...reviewDay, date: dateAfterMidnight, scheduleStatus: 'draft' } },
    ] satisfies PatientDaySummary[]);
    if (path.startsWith('/api/patient-day-summaries?date=')) {
      return Response.json(patients.map(({ id }) => ({ patientId: id, issue: 'No schedule yet' })));
    }
    if (path === '/api/staff/requests/all') return failRequests ? new Response(null, { status: 503 }) : Response.json([
      message, { ...message, id: 'closed', message: 'Completed request', status: 'completed' },
    ]);
    if (path.startsWith('/api/staff/handoff/corrections?')) {
      const since = new URL(path, 'http://localhost').searchParams.get('since');
      return Response.json(since && Date.parse(since) === Date.parse('2026-11-25T07:30:00Z') ? [
        correction, { ...correction, id: 'legacy-correction', patientName: 'Legacy patient', medicationName: null, strengthForm: null,
          previousStatus: 'delayed', previousOccurredAt: null, status: 'refused' },
      ] : []);
    }
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter initialEntries={[initialPath]}><App /></MemoryRouter>);
  return { setTimezone: (value: string) => { timezone = value; } };
}

it('opens from Today and uses a prior clinic date when reviewing an overnight shift', async () => {
  setup('/');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('link', { name: 'Shift handoff' }));
  await screen.findByText('No corrections recorded since the selected start.');
  const date = screen.getByLabelText('Shift start date');
  fireEvent.change(date, { target: { value: '2026-11-24' } });
  fireEvent.change(screen.getByLabelText('Shift start time hour'), { target: { value: '11' } });
  fireEvent.change(screen.getByLabelText('Shift start time minute'), { target: { value: '30' } });
  await user.selectOptions(screen.getByLabelText('Shift start time AM/PM'), 'PM');
  await user.click(screen.getByRole('button', { name: 'Apply shift start' }));

  const corrections = within(screen.getByRole('region', { name: 'Corrected outcomes' }));
  await corrections.findByText(/Fictional medication/);
  expect(corrections.getAllByRole('listitem')[0]?.firstElementChild?.querySelector('time')?.dateTime)
    .toBe(correction.recordedAt);
  expect(corrections.getByText('Medication details unavailable · Dose 2')).toBeTruthy();
  expect(corrections.getByRole('link', { name: patient.name }).getAttribute('href'))
    .toBe('/patients/patient-1/schedule?date=2026-11-24#dose-dose-1');
  expect(corrections.getByText(/Given/).textContent).toContain('10:00:00 PM');
  expect(corrections.getByText(/Missed/)).toBeTruthy();
  const schedules = within(screen.getByRole('region', { name: 'Schedules needing review' }));
  expect(schedules.getByRole('link', { name: patient.name }).getAttribute('href')).toBe('/patients/patient-1/schedule?date=' + currentDate);
  const requests = within(screen.getByRole('region', { name: 'Open requests' }));
  expect(requests.getByText('Can we talk?')).toBeTruthy();
  expect(requests.getByRole('listitem').firstElementChild?.querySelector('time')?.dateTime).toBe(message.createdAt);
  expect(requests.queryByText('Completed request')).toBeNull();
  expect(requests.queryByRole('button')).toBeNull();
});

it('keeps the applied shift start when a new start is invalid or in the future', async () => {
  setup('/staff/handoff');
  const user = userEvent.setup();
  const apply = await screen.findByRole('button', { name: 'Apply shift start' });
  const date = screen.getByLabelText('Shift start date');
  const corrections = within(screen.getByRole('region', { name: 'Corrected outcomes' }));
  const cutoff = await corrections.findByText('2026-11-25 12:00:00 AM -08:00');
  fireEvent.change(date, { target: { value: '' } });
  fireEvent.submit(apply.closest('form')!);
  expect((await screen.findByRole('alert')).textContent).toBe('Choose a valid shift start date and time.');
  fireEvent.change(date, { target: { value: '2026-11-26' } });
  await user.click(apply);
  expect(screen.getByRole('alert').textContent).toBe('Shift start must be at or before the current time.');
  expect(cutoff.isConnected).toBe(true);
});

it('reports an unavailable request inbox while other handoff sections stay available', async () => {
  setup('/staff/handoff', true);
  const requests = within(await screen.findByRole('region', { name: 'Open requests' }));
  expect((await requests.findByRole('alert')).textContent).toContain('Open requests could not be loaded.');
  expect(requests.queryByText('No open requests.')).toBeNull();
  expect(await screen.findByText('No corrections recorded since the selected start.')).toBeTruthy();
  expect(await screen.findByText('Schedule needs updating')).toBeTruthy();
});

it('moves schedule review to the new clinic day and includes missing schedules and drafts without doses', async () => {
  setup('/staff/handoff', false, [patient, draftPatient, missingPatient]);
  expect(await screen.findByText('Schedule needs updating')).toBeTruthy();
  expect((await screen.findByRole('alert')).textContent).toContain('Schedules are incomplete.');
  act(() => {
    vi.setSystemTime(new Date('2026-11-26T08:01:00Z'));
    window.dispatchEvent(new Event('focus'));
  });
  const schedules = within(screen.getByRole('region', { name: 'Schedules needing review' }));
  expect(await schedules.findByText('No schedule yet')).toBeTruthy();
  expect(schedules.getByText('Schedule not generated')).toBeTruthy();
  expect(schedules.getByRole('link', { name: draftPatient.name }).getAttribute('href'))
    .toBe('/patients/draft/schedule?date=' + dateAfterMidnight);
});

it('refreshes the clinic timezone and preserves the selected cutoff instant when the clinic date changes', async () => {
  const { setTimezone } = setup('/staff/handoff');
  await screen.findByText('No corrections recorded since the selected start.');
  expect(screen.getByText('2026-11-25 12:00:00 AM -08:00').getAttribute('dateTime')).toBe('2026-11-25T08:00:00Z');
  setTimezone('Pacific/Kiritimati');
  await userEvent.setup().click(screen.getByRole('button', { name: 'Refresh handoff' }));

  const clinicTime = await screen.findByText('Clinic time · Pacific/Kiritimati');
  expect(clinicTime).toBeTruthy();
  expect(screen.getByText('2026-11-25 10:00:00 PM +14:00').getAttribute('dateTime')).toBe('2026-11-25T08:00:00Z');
  expect(screen.getByLabelText<HTMLInputElement>('Shift start time hour').value).toBe('10');
  expect(screen.getByLabelText<HTMLSelectElement>('Shift start time AM/PM').value).toBe('PM');
  const schedules = within(screen.getByRole('region', { name: 'Schedules needing review' }));
  const link = await schedules.findByRole('link', { name: patient.name });
  expect(link.getAttribute('href')).toBe('/patients/patient-1/schedule?date=' + dateAfterMidnight);
});
