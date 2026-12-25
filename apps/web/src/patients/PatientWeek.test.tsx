import type { DayPlan, RegimenMedication } from '@medspread/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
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

const window = { start: '08:00', end: '19:00' };
const clinic = { timezone: 'America/Los_Angeles', medicationWindow: window };
const medication: RegimenMedication = {
  medicationId: 'med', regimenStartAt: null,
  rules: {
    name: 'Example medication', strengthForm: '10 mg', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  },
};
const day: DayPlan = {
  id: 'day', patientId: 'example', patientVersion: 1, date: '2024-03-02', timezone: clinic.timezone,
  version: 1, medicationWindow: window, windowSource: 'clinic', medications: [],
  meetings: [{ id: 'assignment', meetingId: 'group', source: 'day', rules: { name: 'Skills group', startTime: '14:00', durationMinutes: 30 } }],
  obligations: [
    {
      id: 'dose', dayMedicationId: 'day-med', ordinal: 1, medication, status: 'refused',
      originalScheduledAt: '2024-03-02T17:30:00Z', currentPlannedAt: '2024-03-02T18:00:00Z', pinnedAt: null, cancellationReason: null,
    },
    {
      id: 'given-dose', dayMedicationId: 'day-med', ordinal: 2, medication, status: 'given',
      originalScheduledAt: '2024-03-02T20:00:00Z', currentPlannedAt: '2024-03-02T20:00:00Z', pinnedAt: null, cancellationReason: null,
    },
    {
      id: 'pending-dose', dayMedicationId: 'day-med', ordinal: 3, medication, status: 'pending',
      originalScheduledAt: '2024-03-02T21:00:00Z', currentPlannedAt: '2024-03-02T21:00:00Z', pinnedAt: null, cancellationReason: null,
    },
  ],
  scheduledCarryovers: [], scheduleCarryForward: [], scheduleStatus: 'approved', scheduleFrom: null,
  receivedAdministrations: [{
    eventId: 'event', obligationId: 'yesterday-dose', ownerDayId: 'yesterday', medication,
    occurredAt: '2024-03-02T16:00:00Z', receivingDate: '2024-03-02',
  }],
  givenAtByObligation: { 'given-dose': '2024-03-02T20:10:00Z' },
  needsRefresh: false, refreshReview: null,
};

function renderPatient(path: string, extraDays: DayPlan[] = [], plans: {
  medications?: (date: string) => RegimenMedication[]; meetings?: (date: string) => DayPlan['meetings'];
} = {}) {
  const medications = plans.medications ?? ((date: string) => date >= '2024-02-29' ? [medication] : []);
  const meetings = plans.meetings ?? ((date: string) => date < '2024-03-01' ? [day.meetings[0]!] : []);
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    const url = String(input);
    if (url === '/api/patients') return Response.json([
      { id: 'example', name: 'Example Patient', version: 1, archivedAt: null, medicationWindow: null, username: 'example.patient' },
    ]);
    if (url === '/api/clinic-settings') return Response.json(clinic);
    const [, source, date] = url.match(/^\/api\/patients\/example\/(days|regimen|meetings)\/(.+)$/) ?? [];
    if (source === 'regimen') return Response.json({ version: 1, medications: medications(date!) });
    if (source === 'meetings') return Response.json({ version: 1, meetings: meetings(date!) });
    if (source === 'days') {
      if (date === day.date) return Response.json(day);
      const extraDay = extraDays.find((entry) => entry.date === date);
      if (extraDay) return Response.json(extraDay);
      if (date === '2024-03-03') return Response.json({ message: 'Temporarily unavailable.' }, { status: 503 });
    }
    return Response.json({ message: 'Patient day not found.' }, { status: 404 });
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  return fetch;
}

const weekDay = (name: string) => within(screen.getByRole('region', { name }));

it('shows realized outcomes and effective changes on seven clinic dates, distinguishing missing days from errors', async () => {
  const user = userEvent.setup();
  const fetch = renderPatient('/patients/example/week?date=2024-02-28');
  const week = await screen.findByRole('tabpanel', { name: 'Week' });
  expect(within(week).getAllByRole('region')).toHaveLength(7);
  const missing = weekDay('Thursday, February 29, 2024');
  expect(await missing.findByText('No schedule yet')).toBeTruthy();
  await user.click(missing.getByRole('button', { name: 'Thursday, February 29, 2024' }));
  expect(await missing.findByText(/Add medication.*Example medication/)).toBeTruthy();
  const friday = weekDay('Friday, March 1, 2024');
  await user.click(friday.getByRole('button', { name: 'Friday, March 1, 2024' }));
  expect(await friday.findByText(/Remove event.*Skills group/)).toBeTruthy();
  const realized = weekDay('Saturday, March 2, 2024');
  await user.click(realized.getByRole('button', { name: 'Saturday, March 2, 2024' }));
  expect(await realized.findByText(/Skills group/)).toBeTruthy();
  expect(realized.getByText('Refused').closest('li')?.textContent).toContain('Planned 10:00 AM');
  const givenRows = realized.getAllByText('Given').map((status) => status.closest('li')?.textContent);
  const sameDay = givenRows.find((row) => row?.includes('Dose 2'));
  expect(sameDay).toContain('Planned 12:00 PM');
  expect(sameDay).toContain('Actual 12:10 PM');
  expect(givenRows).toContainEqual(expect.stringContaining('Actual 8:00 AM'));
  const failed = weekDay('Sunday, March 3, 2024');
  expect((await failed.findByRole('alert')).textContent).toContain('Temporarily unavailable.');
  expect(failed.queryByText('No schedule yet')).toBeNull();
  await user.click(failed.getByRole('button', { name: 'Retry' }));
  expect(await failed.findByRole('alert')).toBeTruthy();
  expect(fetch.mock.calls.filter(([url]) => url === '/api/patients/example/days/2024-03-03')).toHaveLength(2);
  expect(weekDay('Tuesday, March 5, 2024').getByRole('link').getAttribute('href')).toBe('/patients/example/schedule?date=2024-03-05');
  expect(screen.queryByRole('button', { name: 'Create patient day' })).toBeNull();
  expect(fetch.mock.calls.every(([, options]) => !options?.method || options.method === 'GET')).toBe(true);
  await user.click(missing.getByRole('link'));
  expect(await screen.findByRole('tab', { name: 'Schedule', selected: true })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('Patient day').value).toBe('2024-02-29');
  expect(await screen.findByRole('button', { name: 'Create patient day' })).toBeTruthy();
});

it('aligns the same clinic time across a daylight-saving transition', async () => {
  const dates = ['2024-03-09', '2024-03-10'];
  const instants = ['2024-03-09T18:00:00Z', '2024-03-10T17:00:00Z'];
  renderPatient('/patients/example/week?date=2024-03-09', dates.map((date, index) => ({
    ...day, date, meetings: [], receivedAdministrations: [],
    obligations: [{ ...day.obligations[0]!, currentPlannedAt: instants[index]! }],
  })));
  const saturday = within(await screen.findByRole('region', { name: 'Saturday, March 9, 2024' }));
  const before = await saturday.findByRole('img', { name: /1 timed dose/ });
  const after = await weekDay('Sunday, March 10, 2024').findByRole('img', { name: /1 timed dose/ });
  expect(before.querySelector<HTMLElement>('.spread-column')?.style.left)
    .toBe(after.querySelector<HTMLElement>('.spread-column')?.style.left);
});

it('uses the selected date and steps by seven clinic dates while keeping keyboard tab navigation', async () => {
  const user = userEvent.setup();
  renderPatient('/patients/example/settings?date=2024-03-08');
  (await screen.findByRole('tab', { name: 'Settings', selected: true })).focus();
  await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Week', selected: true }));
  expect(weekDay('Friday, March 8, 2024').getByRole('link')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Next week' }));
  expect(screen.getByLabelText<HTMLInputElement>('Patient day').value).toBe('2024-03-15');
  expect(weekDay('Thursday, March 21, 2024').getByRole('link')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Previous week' }));
  expect(screen.getByLabelText<HTMLInputElement>('Patient day').value).toBe('2024-03-08');
  await user.click(screen.getByRole('tab', { name: 'Schedule' }));
  expect(screen.getByLabelText<HTMLInputElement>('Patient day').value).toBe('2024-03-08');
});

it('expands another day by keyboard and exposes unrecorded outcomes without a status chip', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-03-02T22:00:00Z'));
  const lateDose = day.obligations[2]!;
  const future = {
    ...day, date: '2024-03-04', meetings: [], receivedAdministrations: [],
    obligations: [{ ...lateDose, currentPlannedAt: '2024-03-04T21:00:00Z' }],
  };
  const user = userEvent.setup();
  renderPatient('/patients/example/week?date=2024-02-28', [future]);
  const realized = within(await screen.findByRole('region', { name: 'Saturday, March 2, 2024' }));
  const toggle = await realized.findByRole('button', { name: 'Saturday, March 2, 2024' });
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  toggle.focus();
  await user.keyboard('{Enter}');
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  const row = (await realized.findByText('Not recorded yet')).closest('li')!;
  expect(row.textContent).toContain('Planned 1:00 PM');
  expect(row.querySelector('.sr-only')).toBeNull();
  expect(row.querySelector('.status-tag')).toBeNull();
  const monday = weekDay('Monday, March 4, 2024');
  await user.click(monday.getByRole('button', { name: 'Monday, March 4, 2024' }));
  expect((await monday.findByText('Not recorded yet')).classList.contains('sr-only')).toBe(true);
});

it('summarizes delayed, cancelled and cross-date doses without misleading plot markers', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2024-03-11T12:00:00Z'));
  const user = userEvent.setup();
  const date = '2024-03-10';
  const obligation = day.obligations[0]!;
  renderPatient('/patients/example/week?date=2024-03-09', [{
    ...day, date, receivedAdministrations: [],
    meetings: [{ ...day.meetings[0]!, rules: { ...day.meetings[0]!.rules, startTime: '02:30' } }],
    obligations: [
      { ...obligation, id: 'cancelled', status: 'cancelled', currentPlannedAt: '2024-03-10T16:00:00Z' },
      { ...obligation, id: 'delayed', status: 'delayed', currentPlannedAt: '2024-03-10T17:00:00Z' },
      { ...obligation, id: 'carryover', status: 'pending', currentPlannedAt: '2024-03-11T07:15:00Z' },
    ],
  }]);
  const sunday = within(await screen.findByRole('region', { name: 'Sunday, March 10, 2024' }));
  expect(await sunday.findByText('0 of 2 given')).toBeTruthy();
  expect(sunday.getByText('1 delayed')).toBeTruthy();
  expect(sunday.getByText('1 dose timed on another date')).toBeTruthy();
  const plot = sunday.getByRole('img', { name: /1 timed dose, 1 delayed, 0 without a planned slot/ });
  expect(plot.querySelector('[data-node="cancelled"]')).toBeNull();
  const toggle = sunday.getByRole('button', { name: 'Sunday, March 10, 2024' });
  expect(toggle.textContent).toContain('Sunday, March 10, 2024');
  await user.click(toggle);
  expect(sunday.getByText('Cancelled')).toBeTruthy();
  expect(sunday.getByText(/Nonexistent local start/)).toBeTruthy();
  expect(sunday.getByText(/Mar 11, 12:15 AM/)).toBeTruthy();
});

it('summarizes a first plan after an empty day in one line with the number of medications and events', async () => {
  const user = userEvent.setup();
  renderPatient('/patients/example/week?date=2024-02-28', [], {
    medications: (date) => date >= '2024-02-29'
      ? [medication, { ...medication, medicationId: 'second', rules: { ...medication.rules, name: 'Second medication' } }] : [],
    meetings: (date) => date >= '2024-02-29' && date < '2024-03-02' ? [day.meetings[0]!] : [],
  });
  await screen.findByRole('tabpanel', { name: 'Week' });
  const thursday = weekDay('Thursday, February 29, 2024');
  await user.click(thursday.getByRole('button', { name: 'Thursday, February 29, 2024' }));
  expect(await thursday.findByText('Add 2 medications · 1 event')).toBeTruthy();
  expect(thursday.queryByText(/^Add medication/)).toBeNull();
  expect(thursday.queryByText(/^Add event/)).toBeNull();
  const saturday = weekDay('Saturday, March 2, 2024');
  await user.click(saturday.getByRole('button', { name: 'Saturday, March 2, 2024' }));
  expect(await saturday.findByText(/^Remove event · Skills group/)).toBeTruthy();
});
