import type { ClinicSettings, DayPlan, DoseObligation, Patient } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { clinicDate } from './days/day-store';
import { stubSignedInFetch } from './staff-test-fetch';

const clinic: ClinicSettings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const today = '2026-11-24';
const summaryPath = '/api/patient-day-summaries?date=';
const medication = { medicationId: 'medication', regimenStartAt: null, rules: {
  name: 'Example medication', strengthForm: '10 mg tablet', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
  minIntervalMinutes: 0, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
} };

function patient(name: string): Patient {
  return { id: name.toLowerCase(), name, username: name.toLowerCase(), version: 1, archivedAt: null, medicationWindow: null };
}

function dose(id: string, status: DoseObligation['status'], currentPlannedAt: string | null = null): DoseObligation {
  return { id, status, ordinal: 1, dayMedicationId: 'day-medication', medication,
    currentPlannedAt, originalScheduledAt: null, pinnedAt: null, cancellationReason: null };
}

function day(name: string, overrides: Partial<DayPlan> = {}): DayPlan {
  return {
    ...clinic, id: name, patientId: name, patientVersion: 1, date: today, version: 1, windowSource: 'clinic',
    needsRefresh: false, refreshReview: null, medications: [], meetings: [], obligations: [],
    receivedAdministrations: [], scheduledCarryovers: [], scheduleCarryForward: [],
    scheduleStatus: 'approved', scheduleFrom: null, ...overrides,
  };
}

function setup(
  patients: Patient[], readDay: (id: string, date: string) => Response | Promise<Response>, settings: ClinicSettings | null = clinic,
  handle?: (path: string, options?: RequestInit) => Response | undefined,
) {
  const requests = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    const handled = handle?.(path, options);
    if (handled) return handled;
    if (path === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    if (path === '/api/staff/requests') return Response.json([]);
    if (path === '/api/clinic-settings') return settings ? Response.json(settings) : new Response(null, { status: 503 });
    if (path === '/api/patients') return Response.json(patients);
    if (path.startsWith(summaryPath)) {
      // Earlier days have no schedule unless a test supplies one.
      if (path.slice(summaryPath.length) < clinicDate(clinic.timezone, new Date())) {
        return Response.json(patients.map(({ id: patientId }) => ({ patientId, issue: 'No schedule yet' })));
      }
      const summaries = await Promise.all(patients.filter(({ archivedAt }) => !archivedAt).map(async ({ id: patientId }) => {
        const response = await readDay(patientId, path.slice(summaryPath.length));
        return response.ok ? { patientId, day: await response.json() }
          : { patientId, issue: response.status === 404 ? 'No schedule yet' : 'Schedule unavailable' };
      }));
      return Response.json(summaries);
    }
    const [, id, date] = /^\/api\/patients\/([^/]+)\/days\/(.+)$/.exec(path) ?? [];
    return id && date ? readDay(id, date) : new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter><App /></MemoryRouter>);
  return requests;
}

const attention = () => within(screen.getByRole('region', { name: 'Needs attention' }));
const upcoming = () => within(screen.getByRole('region', { name: 'Coming up' }));
const refresh = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('lands on Today and returns there with the keyboard using the brand link', async () => {
  setup([], () => new Response(null, { status: 404 }));
  const user = userEvent.setup();
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  await screen.findByText('No active patients.');
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  expect(nav.getAllByRole('link').map((link) => link.textContent)).toEqual(['Today', 'Requests', 'Patients', 'Medications', 'Events', 'Settings']);
  await user.click(nav.getByRole('link', { name: 'Patients' }));
  expect(screen.getByRole('heading', { name: 'Patients', level: 1 })).toBeTruthy();
  const brand = screen.getByRole('link', { name: 'medspread' });
  brand.focus();
  await user.keyboard('{Enter}');
  expect(screen.getByRole('heading', { name: 'Today', level: 1 })).toBeTruthy();
  await screen.findByText('No active patients.');
});

it('shows effective outcomes and the earliest ten clinic-day slots across active patients', async () => {
  const at = (minutes: string) => '2026-11-25T02:' + minutes + ':00Z';
  const delayed = dose('delayed', 'delayed', at('05'));
  const givenHere = dose('received', 'delayed', at('01'));
  const alpha = day('alpha', {
    obligations: [delayed, dose('past', 'pending', '2026-11-25T01:30:00Z'),
      dose('missed', 'missed'), dose('refused', 'refused'), dose('cancelled', 'cancelled', at('01')),
      dose('other-day', 'pending', '2026-11-25T08:00:00Z'), dose('yesterday', 'pending', '2026-11-24T07:59:00Z'),
      ...['11', '12', '13', '14', '15', '16', '17', '18', '19'].map((time) => dose(time, 'pending', at(time)))],
    scheduledCarryovers: [
      { ownerDayId: 'prior', obligation: { ...delayed, currentPlannedAt: at('02') } },
      { ownerDayId: 'prior', obligation: givenHere },
      { ownerDayId: 'prior', obligation: dose('carried', 'pending', at('04')) },
    ],
    receivedAdministrations: [{ ownerDayId: 'prior', obligationId: givenHere.id, eventId: 'event', medication, occurredAt: at('01') }],
  });
  const beta = day('beta', { obligations: [dose('first', 'pending', at('00'))] });
  const requests = setup([patient('Alpha'), patient('Beta'), { ...patient('Archived'), archivedAt: today }],
    (id) => Response.json(id === 'alpha' ? alpha : beta));
  await screen.findByText('November 24, 2026');
  expect(screen.queryByText('America/Los_Angeles')).toBeNull();
  expect(screen.getByText('2 active patients')).toBeTruthy();
  await attention().findByText('1 delayed');
  expect(attention().getByText('1 missed')).toBeTruthy();
  expect(attention().getByText('1 refused')).toBeTruthy();
  const summary = screen.getByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('1 / 18 doses given');
  const chart = within(summary).getByRole('img').getAttribute('aria-label');
  expect(chart).toContain('14 timed doses');
  expect(chart).toContain('1 given');
  expect(chart).toContain('1 past planned time');
  expect(chart).toContain('2 without a planned slot');
  expect(attention().getByText('Past planned time — no outcome recorded (1)')).toBeTruthy();
  const rows = upcoming().getAllByRole('listitem');
  expect(rows.map((row) => within(row).getByRole('heading').querySelector('time')?.textContent)).toEqual(
    ['6:00 PM', '6:04 PM', '6:05 PM', '6:11 PM', '6:12 PM', '6:13 PM', '6:14 PM', '6:15 PM', '6:16 PM', '6:17 PM'],
  );
  expect(within(rows[0]!).getByRole('link', { name: /Beta.*Example medication.*6:00 PM/ }).getAttribute('href'))
    .toBe('/patients/beta/schedule?date=' + today + '#dose-first');
  expect(within(rows[1]!).getByRole('link', { name: 'Alpha' }).getAttribute('href')).toBe('/patients/alpha/schedule?date=' + today);
  expect(within(rows[1]!).getByText('Example medication · 10 mg tablet')).toBeTruthy();
  expect(upcoming().getByText('Showing 10 of 12 upcoming doses.')).toBeTruthy();
  expect(requests.mock.calls.filter(([url]) => url === summaryPath + today)).toHaveLength(1);
  expect(requests.mock.calls.some(([url]) => String(url).includes('/days/'))).toBe(false);
});

it('counts received-only outcomes once without plotting their actual times or cancelled slots', async () => {
  const event = { ownerDayId: 'prior', obligationId: 'received', eventId: 'event', medication, occurredAt: '2026-11-25T01:30:00Z' };
  setup([patient('Alpha')], () => Response.json(day('alpha', {
    obligations: [dose('cancelled', 'cancelled', '2026-11-25T01:00:00Z')],
    receivedAdministrations: [event, event, { ...event, obligationId: 'cancelled' }],
  })));
  const summary = await screen.findByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('1 / 1 doses given');
  expect(within(summary).queryByRole('img')).toBeNull();
  expect(summary.textContent).toContain('1 dose has no planned time on this clinic day');
});

it('groups equal instants and counts the entire eligible round before limiting the list', async () => {
  const patients = Array.from({ length: 12 }, (_, i) => patient('Patient' + i));
  setup(patients, (id) => Response.json(day(id, {
    needsRefresh: id === 'patient11',
    obligations: [dose(id, 'pending', id === 'patient0' ? '2026-11-24T19:48:00-08:00' : '2026-11-25T03:48:00Z')],
  })));
  const summary = await screen.findByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('7:48 PM next approved round · 11 doses');
  expect(summary.textContent).toContain('1 more dose at 7:48 PM needs schedule review');
  expect(upcoming().getByText('7:48 PM')).toBeTruthy();
  expect(upcoming().getByText('in 1 h 48 min')).toBeTruthy();
  expect(upcoming().getAllByRole('listitem')).toHaveLength(10);
  expect(attention().getByText('11 patients on track')).toBeTruthy();
});

it('distinguishes earlier unapproved slots from the next approved round', async () => {
  setup([patient('Alpha'), patient('Beta')], id => Response.json(day(id, id === 'alpha' ? {
    scheduleStatus: 'needs-review',
    obligations: [dose('earlier', 'delayed', '2026-11-25T02:45:00Z'), dose('later', 'pending', '2026-11-25T03:30:00Z')],
  } : { obligations: [dose('eligible', 'pending', '2026-11-25T03:00:00Z')] })));
  const summary = await screen.findByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('7:00 PM next approved round · 1 dose');
  expect(summary.textContent).toContain('2 other upcoming doses need schedule review');
  expect(upcoming().getAllByRole('listitem')).toHaveLength(1);
});

it('qualifies the next round when some patient schedules are unavailable', async () => {
  setup([patient('Alpha'), patient('Beta')], id => id === 'alpha' ? new Response(null, { status: 503 })
    : Response.json(day(id, { obligations: [dose('eligible', 'pending', '2026-11-25T03:00:00Z')] })));
  const summary = await screen.findByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('7:00 PM next known round · 1 dose');
  expect(summary.textContent).toContain('Partial totals');
  expect(attention().queryByText(/on track/)).toBeNull();
});

it('names the patient for each schedule action and flags unscheduled doses alongside outcomes', async () => {
  setup([patient('Alpha'), patient('Beta'), patient('Gamma')], id => id === 'gamma'
    ? new Response(null, { status: 404 })
    : Response.json(day(id, {
      needsRefresh: id === 'beta',
      obligations: [dose('missed', 'missed'), dose('unscheduled', 'pending')],
    })));
  await screen.findByText('No schedule yet');
  expect(attention().getByRole('link', { name: 'Open schedule for Gamma' }).getAttribute('href'))
    .toBe('/patients/gamma/schedule?date=' + today);
  const alpha = attention().getByRole('link', { name: 'Review schedule for Alpha' }).closest('li')!;
  expect(within(alpha).getByText('No planned time')).toBeTruthy();
  expect(within(alpha).getByText('1 missed')).toBeTruthy();
  const beta = attention().getByRole('link', { name: 'Review schedule for Beta' }).closest('li')!;
  expect(within(beta).queryByText('No planned time')).toBeNull();
  expect(within(beta).getByText('Review inherited settings')).toBeTruthy();
});

it('moves focus from Refresh through the daily actions in phone reading order', async () => {
  setup([], () => new Response(null, { status: 404 }));
  const user = userEvent.setup();
  await screen.findByText('No active patients.');
  refresh().focus();
  for (const name of ['Medication rounds', 'Groups', 'Shift handoff']) {
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('link', { name }));
  }
});

it('ranks late patients before outcomes and schedule issues, retaining patient order for ties', async () => {
  setup(['Draft', 'Missed', 'Alpha', 'Beta', 'Delayed', 'Unplanned'].map(patient), (id) => {
    if (id === 'draft') return new Response(null, { status: 404 });
    return Response.json(day(id, { obligations: [
      id === 'missed' || id === 'delayed' ? dose(id, id)
        : dose(id, 'pending', id === 'unplanned' ? null : '2026-11-25T01:18:00Z'),
    ] }));
  });
  await screen.findByText('Outcomes to review today');
  expect(attention().getAllByRole('link', { name: /^(Alpha|Beta|Missed|Delayed|Draft|Unplanned)$/ })
    .map(link => link.textContent)).toEqual(['Alpha', 'Beta', 'Missed', 'Delayed', 'Draft', 'Unplanned']);
  expect(attention().getAllByText('No planned time').map(note => note.closest('li')?.querySelector('a')?.textContent))
    .toEqual(['Delayed', 'Unplanned']);
  expect(attention().queryByText(/on track/)).toBeNull();
});

it('focuses the selected upcoming dose on the requested patient day once it loads', async () => {
  const user = userEvent.setup();
  const schedule = day('alpha', {
    obligations: [dose('first', 'pending', '2026-11-25T02:15:00Z'),
      { ...dose('second', 'pending', '2026-11-25T02:30:00Z'), ordinal: 2 }],
  });
  let resolveSchedule!: (response: Response) => void;
  const pendingSchedule = new Promise<Response>((resolve) => { resolveSchedule = resolve; });
  let reads = 0;
  const requests = setup([patient('Alpha'), patient('Beta')], (id, date) => {
    if (id !== 'alpha' || date !== today) return Response.json(day(id));
    return ++reads === 1 ? Response.json(schedule) : pendingSchedule;
  });

  await screen.findByRole('heading', { name: 'Today', level: 1 });
  const selectedRow = (await upcoming().findByText('6:30 PM')).closest('li')!;
  const link = within(selectedRow).getByRole('link');
  link.focus();
  await user.keyboard('{Enter}');
  await screen.findByText('Loading patient day...');
  expect(screen.queryByRole('region', { name: 'Daily timeline' })).toBeNull();
  resolveSchedule(Response.json(schedule));

  const timeline = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  const selected = timeline.getByRole('heading', { name: 'Example medication · Dose 2' });
  expect(document.activeElement).toBe(selected);
  expect(document.querySelectorAll('#dose-second')).toHaveLength(1);
  expect(timeline.getByRole('listitem', { name: 'Example medication · Dose 2' }).contains(selected)).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>('Patient day').value).toBe(today);
  expect(screen.getByRole('heading', { name: 'Alpha', level: 1 })).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(requests.mock.calls.some(([, options]) => options?.method && options.method !== 'GET')).toBe(false);
});

it('lists past pending doses with a Record button for each', async () => {
  const user = userEvent.setup();
  const schedule = day('alpha', {
    obligations: [dose('later', 'pending', '2026-11-25T02:15:00Z'),
      dose('delayed', 'delayed', '2026-11-25T01:15:00Z'),
      { ...dose('overdue', 'pending', '2026-11-25T01:30:00Z'), ordinal: 2 }],
    scheduledCarryovers: [{ ownerDayId: 'prior', obligation: dose('carried', 'pending', '2026-11-25T01:00:00Z') }],
  });
  setup([patient('Alpha')], () => Response.json(schedule));

  const section = within(await screen.findByRole('region', { name: 'Needs attention' }));
  const toggle = await section.findByText('Past planned time — no outcome recorded (2)');
  const details = toggle.closest('details');
  expect(details?.open).toBe(true);
  await user.click(toggle);
  expect(details?.open).toBe(false);
  await user.click(toggle);
  expect(details?.open).toBe(true);
  expect(within(details!).queryByRole('link')).toBeNull();
  const buttons = within(details!).getAllByRole('button');
  expect(buttons.map((button) => button.textContent)).toEqual(['Record', 'Record']);
  expect(buttons[1]!.getAttribute('aria-label')).toBe('Record · Alpha · Example medication · Dose 2 · 5:30 PM');
  expect(within(details!).getByText('5:30 PM')).toBeTruthy();
  expect(within(details!).getByText('30 min')).toBeTruthy();
  expect(within(details!).getByText('60 min')).toBeTruthy();
});

it('names unavailable patients, flags unready schedules and clears partial data after Refresh', async () => {
  let unavailable = true;
  const planned = dose('pending', 'pending', '2026-11-25T02:30:00Z');
  const patients = ['Missing', 'Unavailable', 'Review', 'Inherited', 'Draft'].map(patient);
  setup(patients, (id) => {
    switch (id) {
      case 'missing': return new Response(null, { status: 404 });
      case 'unavailable': return unavailable ? new Response(null, { status: 503 }) : Response.json(day(id));
      case 'review': return Response.json(day(id, { scheduleStatus: 'needs-review', obligations: [planned] }));
      case 'inherited': return Response.json(day(id, { needsRefresh: true, obligations: [planned] }));
      default: return Response.json({
        ...day(id, { scheduleStatus: 'draft', obligations: [planned] }), scheduleCause: 'Example medication cannot fit.',
      });
    }
  });
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  await attention().findByText('No schedule yet');
  expect(attention().getByText('Schedule needs updating')).toBeTruthy();
  expect(attention().getByText('Review inherited settings')).toBeTruthy();
  const draft = attention().getByRole('link', { name: 'Draft' }).closest('li')!;
  expect(within(draft).getByText('Schedule not generated')).toBeTruthy();
  expect(within(draft).getByText('Example medication cannot fit.')).toBeTruthy();
  expect(attention().getAllByText('Example medication cannot fit.')).toHaveLength(1);
  const unavailableRow = attention().getByRole('link', { name: 'Unavailable' }).closest('li')!;
  expect(within(unavailableRow).getByText('Schedule unavailable')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toMatch(/incomplete/i);
  expect(attention().queryByText(/on track/)).toBeNull();
  expect(screen.getByRole('region', { name: 'Clinic day' }).textContent).toContain('Partial totals');
  expect(screen.getByText('Next round unknown')).toBeTruthy();
  expect(upcoming().queryAllByRole('listitem')).toHaveLength(0);
  expect(upcoming().queryByText('No upcoming doses.')).toBeNull();
  unavailable = false;
  fireEvent.click(refresh());
  expect(refresh().disabled).toBe(true);
  expect(screen.getByRole('alert').textContent).toMatch(/incomplete/i);
  expect(upcoming().queryByText('No upcoming doses.')).toBeNull();
  await upcoming().findByText('No approved upcoming doses.');
  const summary = screen.getByRole('region', { name: 'Clinic day' });
  expect(summary.textContent).toContain('No approved round');
  expect(summary.textContent).toContain('3 upcoming doses need schedule review');
  expect(attention().queryByRole('link', { name: 'Unavailable' })).toBeNull();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('includes upcoming doses when a saved day uses an alias for the current clinic timezone', async () => {
  setup([patient('Alpha')], () => Response.json(day('alpha', {
    timezone: 'US/Pacific', obligations: [dose('pending', 'pending', '2026-11-25T02:30:00Z')],
  })));
  const comingUp = within(await screen.findByRole('region', { name: 'Coming up' }));
  await comingUp.findByText('6:30 PM');
  expect(attention().queryByText(/timezone differs/)).toBeNull();
});

it.each([
  ['2026-03-08', '2026-03-08T08:00:00Z', '2026-03-09T07:00:00Z'],
  ['2026-11-01', '2026-11-01T07:00:00Z', '2026-11-02T08:00:00Z'],
])('checks the clinic-day limits on the clock change at %s', async (date, start, end) => {
  vi.setSystemTime(new Date(start));
  const finalSlot = new Date(Date.parse(end) - 60_000).toISOString();
  setup([patient('Alpha')], () => Response.json(day('alpha', { date, obligations: [
    dose('prior-day', 'pending', new Date(Date.parse(start) - 1).toISOString()),
    dose('first', 'pending', start),
    dose('last', 'pending', finalSlot),
    dose('next-day', 'pending', end),
  ] })));
  await screen.findByRole('region', { name: 'Clinic day' });
  expect(upcoming().getByText('11:59 PM')).toBeTruthy();
  expect(upcoming().getAllByRole('listitem').map((row) => row.querySelector('time')?.dateTime)).toEqual([start, finalSlot]);
  expect(attention().queryByText(/Past planned time/)).toBeNull();
});

it('flags a saved day in a different timezone instead of implying all-clear', async () => {
  setup([patient('Alpha')], () => Response.json(day('alpha', {
    timezone: 'Pacific/Honolulu',
    obligations: [dose('pending', 'pending', '2026-11-25T08:00:00Z')],
  })));
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  await attention().findByText('Schedule timezone differs from clinic settings — review schedule');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(/doses given/)).toBeNull();
  expect(attention().queryByText('Nothing needs attention.')).toBeNull();
  expect(upcoming().queryAllByRole('listitem')).toHaveLength(0);
});

it('reports when clinic settings cannot be loaded and omits the all-clear', async () => {
  const requests = setup([patient('Alpha')], () => new Response(null, { status: 404 }), null);
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  const content = within(screen.getByRole('main'));
  expect((await content.findByRole('alert')).textContent).toContain('Today’s schedules could not be loaded.');
  expect(attention().queryByText('Nothing needs attention.')).toBeNull();
  expect(requests.mock.calls.some(([url]) => String(url).startsWith(summaryPath))).toBe(false);
});

it.each(['/api/patients', '/api/clinic-settings', summaryPath + today])(
  'allows retry when %s stalls', async (stalledPath) => {
    vi.useRealTimers();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
    let connected = false;
    let stalledSignal: AbortSignal | null | undefined;
    const patientDayPath = summaryPath + today;
    stubSignedInFetch(async (input, options) => {
      const path = String(input);
      if (path === stalledPath && !connected) {
        stalledSignal = options?.signal;
        return new Promise<Response>((_, reject) => {
          stalledSignal?.addEventListener('abort', () => reject(stalledSignal?.reason), { once: true });
        });
      }
      if (path === '/api/patients') return Response.json([patient('Alpha')]);
      if (path === '/api/staff/requests') return Response.json([]);
      if (path === '/api/clinic-settings') return Response.json(clinic);
      if (path === patientDayPath) return Response.json([{ patientId: 'alpha', day: day('alpha') }]);
      return new Response(null, { status: 404 });
    });
    await act(async () => { render(<MemoryRouter><App /></MemoryRouter>); });
    expect(refresh().disabled).toBe(true);

    await act(() => vi.advanceTimersByTimeAsync(90_000));
    expect(stalledSignal?.aborted).toBe(true);
    expect(refresh().disabled).toBe(false);
    expect(screen.getByRole('alert').textContent).toContain('Use Refresh to retry.');
    if (stalledPath === patientDayPath) expect(attention().getByText('Schedule unavailable')).toBeTruthy();

    connected = true;
    await act(async () => { fireEvent.click(refresh()); });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(attention().getByText('Nothing needs attention.')).toBeTruthy();
  },
);

it('clears previous dates at clinic midnight and ignores older in-flight refreshes', async () => {
  let finishOld!: (response: Response) => void;
  const oldRefresh = new Promise<Response>((resolve) => { finishOld = resolve; });
  let dayReads = 0;
  let pendingNew!: (response: Response) => void;
  const newDate = new Promise<Response>((resolve) => { pendingNew = resolve; });
  const requests = setup([patient('Alpha')], (_id, date) => {
    if (date === '2026-11-25') return newDate;
    dayReads += 1;
    if (dayReads > 1) return oldRefresh;
    return Response.json(day('alpha', { obligations: [dose('pending', 'pending', '2026-11-25T07:30:00Z')] }));
  });
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  await upcoming().findByText('11:30 PM');
  const focused = upcoming().getByRole('link', { name: /Alpha.*11:30 PM/ });
  focused.focus();
  fireEvent(window, new Event('focus'));
  await vi.waitFor(() => expect(dayReads).toBe(2));
  expect(document.activeElement).toBe(focused);
  expect(upcoming().getByText('11:30 PM')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toMatch(/refreshing/i);
  expect(attention().getByText('1 patient on track')).toBeTruthy();
  vi.setSystemTime(new Date('2026-11-25T08:00:00Z'));
  fireEvent(window, new Event('focus'));
  expect(upcoming().queryByText('11:30 PM')).toBeNull();
  expect(attention().queryByText(/on track/)).toBeNull();
  await vi.waitFor(() => expect(requests.mock.calls.some(([url]) => url === summaryPath + '2026-11-25')).toBe(true));
  await screen.findByText('November 25, 2026');
  expect(screen.queryByText('November 24, 2026')).toBeNull();
  expect(attention().queryByText('Nothing needs attention.')).toBeNull();
  await act(async () => pendingNew(Response.json(day('alpha', { date: '2026-11-25' }))));
  await attention().findByText('Nothing needs attention.');
  await act(async () => finishOld(new Response(null, { status: 404 })));
  expect(attention().queryByText('No schedule yet')).toBeNull();
  expect(attention().getByText('Nothing needs attention.')).toBeTruthy();
});

it('displays the result of a slow read that crosses the refresh interval', async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-11-25T02:00:00Z'));
  let complete!: (response: Response) => void;
  const slow = new Promise<Response>((resolve) => { complete = resolve; });
  let reads = 0;
  await act(async () => {
    setup([patient('Alpha')], () => ++reads === 1 ? slow : new Promise<Response>(() => {}));
  });
  expect(screen.getByRole('status').textContent).toMatch(/loading/i);
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  await act(async () => complete(Response.json(day('alpha', { obligations: [dose('missed', 'missed')] }))));
  expect(attention().getByText('1 missed')).toBeTruthy();
});

it('refreshes elapsed slots each minute and switches dates at clinic midnight without focus', async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(new Date('2026-11-25T07:58:45Z'));
  await act(async () => {
    setup([patient('Alpha')], (_id, date) => Response.json(day('alpha', {
      date,
      obligations: date === today ? [dose('pending', 'pending', '2026-11-25T07:59:00Z')] : [],
    })));
  });
  expect(upcoming().getByText('11:59 PM')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(60_000));
  expect(attention().getByText('Past planned time — no outcome recorded (1)')).toBeTruthy();
  expect(upcoming().getByText('No upcoming doses.')).toBeTruthy();
  await act(async () => vi.advanceTimersByTimeAsync(15_000));
  expect(screen.getByText('November 25, 2026')).toBeTruthy();
  expect(attention().getByText('Nothing needs attention.')).toBeTruthy();
});

describe('what a phone folds', () => {
  const names = ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'];
  const more = () => attention().getByRole('button', { name: /^Show \d+ more patient/ });
  const folded = () => attention().getAllByRole('link', { name: new RegExp('^(' + names.join('|') + ')$') })
    .filter((link) => link.closest('.today-extra')).map((link) => link.textContent);

  it('folds patients after the third and counts the late doses among them', async () => {
    const user = userEvent.setup();
    setup(names.map(patient), (id) => Response.json(day(id, { obligations: [
      dose(id + '-a', 'pending', '2026-11-25T01:00:00Z'), { ...dose(id + '-b', 'pending', '2026-11-25T01:30:00Z'), ordinal: 2 },
      dose(id + '-next', 'pending', '2026-11-25T02:30:00Z'), dose(id + '-later', 'pending', '2026-11-25T03:30:00Z'),
    ] })));
    await screen.findByRole('button', { name: 'Show 2 more patients 4 more past planned time' });
    expect(folded()).toEqual(['Delta', 'Epsilon']);
    const section = screen.getByRole('region', { name: 'Needs attention' });
    expect(more().getAttribute('aria-expanded')).toBe('false');
    await user.click(more());
    expect(section.getAttribute('data-all')).toBe('open');
    await user.click(attention().getByRole('button', { name: 'Show fewer patients' }));
    expect(section.getAttribute('data-all')).toBeNull();

    const rows = upcoming().getAllByRole('listitem');
    expect(rows.map((row) => row.classList.contains('today-later'))).toEqual([...Array<boolean>(5).fill(false), ...Array<boolean>(5).fill(true)]);
    expect(upcoming().getByText('Showing 5 of 10 upcoming doses.')).toBeTruthy();

    const chart = screen.getByRole('button', { name: 'Show day chart' });
    await user.click(chart);
    expect(chart.textContent).toBe('Hide day chart');
    expect(chart.getAttribute('aria-expanded')).toBe('true');
  });

  it('says when no folded patient is late and offers no button for three rows', async () => {
    setup(names.map(patient), () => new Response(null, { status: 404 }));
    await screen.findByRole('button', { name: 'Show 2 more patients none past planned time' });
    cleanup();
    setup(names.slice(0, 3).map(patient), () => new Response(null, { status: 404 }));
    await screen.findAllByText('No schedule yet');
    expect(attention().queryByRole('button', { name: /more patient/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Show day chart' })).toBeNull();
  });

  it('folds incomplete summaries without dropping their count', async () => {
    setup(names.map(patient), (id) => id === 'alpha'
      ? Response.json(day(id, { obligations: [dose(id, 'pending', '2026-11-25T01:00:00Z')] }))
      : new Response(null, { status: 503 }));
    await screen.findByRole('button', { name: 'Show 2 more patients none past planned time' });
    expect(screen.getByText('Partial totals · available schedules only')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Needs attention' }).parentElement?.textContent).toContain('· 5');
    expect(folded()).toEqual(['Delta', 'Epsilon']);
  });
});

describe('recording an outcome from Today', () => {
  const early = dose('early', 'pending', '2026-11-25T01:00:00Z');
  const later = { ...dose('later', 'pending', '2026-11-25T01:30:00Z'), ordinal: 2 };

  beforeEach(() => {
    Object.defineProperties(HTMLDialogElement.prototype, {
      showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
      close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
    });
  });

  function setupRecording({ stale = false, previewFails = false, cause = '' } = {}) {
    let current = day('alpha', { obligations: [early, later] });
    const writes: string[] = [];
    const requests = setup([patient('Alpha')], () => Response.json(current), clinic, (path, options) => {
      if (options?.method === 'POST') writes.push(path);
      const [, id, events] = /^\/api\/doses\/([^/]+)(\/events)$/.exec(path) ?? [];
      if (id && events) {
        const obligation = current.obligations.find((item) => item.id === id)!;
        if (options?.method !== 'POST') {
          return Response.json({ ownerDay: current, obligation, latestEventId: null, effectiveEventId: null, receivingDays: [], events: [] });
        }
        if (stale) {
          current = { ...current, version: current.version + 1 };
          return Response.json({ message: 'Day changed.' }, { status: 409 });
        }
        const { status, occurredAt } = JSON.parse(String(options.body)) as { status: DoseObligation['status']; occurredAt: string | null };
        current = {
          ...current, version: current.version + 1, scheduleStatus: status === 'given' ? 'needs-review' : 'approved',
          obligations: current.obligations.map((item) => item.id === id ? { ...item, status } : item),
        };
        return Response.json({
          event: { id: 'event-' + id, obligationId: id, status, occurredAt, receivingDate: occurredAt && today },
          obligation: { ...obligation, status }, ownerDayVersion: current.version, scheduleStatusBeforeRecord: 'approved',
        });
      }
      if (path === '/api/days/alpha/schedule-preview') {
        if (cause) {
          return Response.json({ id: 'proposal', result: { status: 'infeasible', inputVersion: current.version,
            unresolved: [later.id], assignments: [], discrepancies: [], carryForward: [],
            conflicts: [{ ruleId: 'minimum-interval', message: cause, medicationIds: [], obligationIds: [] }] } });
        }
        return previewFails ? Response.json({ message: 'Solver stopped.' }, { status: 500 }) : undefined;
      }
      return undefined;
    });
    return { requests, writes, user: userEvent.setup() };
  }

  const record = (ordinal: number) => attention().getByRole<HTMLButtonElement>('button', {
    name: new RegExp('^Record · Alpha · Example medication · Dose ' + ordinal),
  });
  const needsAttention = () => screen.getByRole('heading', { name: 'Needs attention' });
  const dialog = async () => within(await screen.findByRole('dialog', { name: 'Record outcome' }));

  it('opens the outcome dialog and returns focus to the button on cancel', async () => {
    const { user, writes } = setupRecording();
    await screen.findByText('Past planned time — no outcome recorded (2)');
    record(1).focus();
    await user.keyboard('{Enter}');
    const modal = await dialog();
    await modal.findByLabelText('Outcome');
    expect(modal.getByText('Alpha')).toBeTruthy();
    await user.click(modal.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(record(1));
    expect(writes).toEqual([]);
  });

  it('refreshes after a save and moves focus to the next Record button, then the heading', async () => {
    const { user } = setupRecording();
    await screen.findByText('Past planned time — no outcome recorded (2)');
    for (const [ordinal, left] of [[1, 2], [2, 0]] as const) {
      await user.click(record(ordinal));
      const modal = await dialog();
      await user.selectOptions(await modal.findByLabelText('Outcome'), 'missed');
      await user.click(modal.getByRole('button', { name: 'Save outcome' }));
      await vi.waitFor(() => expect(attention().queryByRole('button', { name: new RegExp('Dose ' + ordinal) })).toBeNull());
      expect(screen.queryByRole('dialog')).toBeNull();
      await vi.waitFor(() => expect(document.activeElement).toBe(left ? record(left) : needsAttention()));
    }
  });

  it('wraps to an earlier Record button after saving the last one', async () => {
    const { user } = setupRecording();
    await screen.findByText('Past planned time — no outcome recorded (2)');
    await user.click(record(2));
    const modal = await dialog();
    await user.selectOptions(await modal.findByLabelText('Outcome'), 'refused');
    await user.click(modal.getByRole('button', { name: 'Save outcome' }));
    await vi.waitFor(() => expect(attention().queryByRole('button', { name: /Dose 2/ })).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(record(1)));
  });

  it('keeps the draft after a version conflict', async () => {
    const { user } = setupRecording({ stale: true });
    await screen.findByText('Past planned time — no outcome recorded (2)');
    await user.click(record(1));
    const modal = await dialog();
    await user.type(await modal.findByLabelText('Notes (optional)'), 'draft note');
    await user.click(modal.getByRole('button', { name: 'Save outcome' }));
    expect((await modal.findByRole('alert')).textContent).toContain('Your draft is still here');
    expect(modal.getByLabelText<HTMLTextAreaElement>('Notes (optional)').value).toBe('draft note');
  });

  it('keeps a failed schedule update on the page with a retry', async () => {
    const { user } = setupRecording({ previewFails: true });
    await screen.findByText('Past planned time — no outcome recorded (2)');
    await user.click(record(1));
    const modal = await dialog();
    await user.click(await modal.findByRole('button', { name: 'Save outcome' }));
    const notice = within(await screen.findByRole('region', { name: 'Schedule update' }));
    expect(notice.getByText('Alpha · Schedule needs review.')).toBeTruthy();
    expect(notice.getByText('Solver stopped.')).toBeTruthy();
    expect(notice.getByRole('button', { name: 'Retry schedule update' })).toBeTruthy();
    await vi.waitFor(() => expect(attention().queryByRole('button', { name: /Dose 1/ })).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(record(2)));
    expect(record(2).disabled).toBe(false);
  });

  it('names the cause when the remaining doses cannot fit and links to the patient schedule', async () => {
    const cause = 'Example medication needs 4 h between doses. 1 dose can’t fit before 7:00 PM.';
    const { user } = setupRecording({ cause });
    await screen.findByText('Past planned time — no outcome recorded (2)');
    await user.click(record(1));
    const modal = await dialog();
    await user.click(await modal.findByRole('button', { name: 'Save outcome' }));
    const notice = within(await screen.findByRole('region', { name: 'Schedule update' }));
    expect(notice.getByText('Dose record saved.')).toBeTruthy();
    expect(notice.getByText(cause)).toBeTruthy();
    expect(notice.queryByRole('button', { name: /Retry|Recalculate/ })).toBeNull();
    expect(notice.getByRole('link', { name: 'Open patient schedule' }).getAttribute('href'))
      .toBe('/patients/alpha/schedule?date=' + today);
  });

  it('keeps the dialog and its draft through a refresh that removes the dose', async () => {
    let recorded = false;
    const requests = setup([patient('Alpha')], () => Response.json(day('alpha', {
      obligations: [recorded ? { ...early, status: 'given' } : early],
    })), clinic, (path) => path === '/api/doses/early/events' ? Response.json({
      ownerDay: day('alpha', { obligations: [early] }), obligation: early, latestEventId: null, effectiveEventId: null,
      receivingDays: [], events: [],
    }) : undefined);
    const user = userEvent.setup();
    await screen.findByText('Past planned time — no outcome recorded (1)');
    await user.click(record(1));
    const modal = await dialog();
    await user.type(await modal.findByLabelText('Notes (optional)'), 'draft note');
    recorded = true;
    fireEvent(window, new Event('focus'));
    await vi.waitFor(() => expect(attention().queryByRole('button', { name: /Record/ })).toBeNull());
    expect(requests.mock.calls.filter(([url]) => String(url) === summaryPath + today)).toHaveLength(2);
    expect(modal.getByLabelText<HTMLTextAreaElement>('Notes (optional)').value).toBe('draft note');
    await user.click(modal.getByRole('button', { name: 'Close' }));
    expect(document.activeElement).toBe(needsAttention());
  });
});
