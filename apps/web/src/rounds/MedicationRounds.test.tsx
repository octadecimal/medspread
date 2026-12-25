import type { AdministrationEvent, AdministrationHistory, DayPlan, DoseObligation, Patient } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';

const date = '2026-11-24';
const previousDate = '2026-11-23';
const clinic = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const roster: Patient[] = ['Amara', 'Basil', 'Missing', 'Unavailable', 'Archived'].map((name) => ({
  name, id: name.toLowerCase(), username: name.toLowerCase(), version: 1, medicationWindow: null,
  archivedAt: name === 'Archived' ? date : null,
}));

function dose(id: string, at: string | null, status: DoseObligation['status'] = 'pending'): DoseObligation {
  return {
    id, dayMedicationId: 'day-medication', ordinal: 1, status, currentPlannedAt: at && date + 'T' + at + ':00Z',
    originalScheduledAt: null, pinnedAt: null, cancellationReason: null,
    medication: {
      medicationId: id, regimenStartAt: null,
      rules: {
        name: id + ' tablet', strengthForm: 'Test form', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
        minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
      },
    },
  };
}

const first = dose('First', '16:00');
const next = dose('Next', '20:00');
const amara: DayPlan = {
  ...clinic, id: 'day-amara', patientId: 'amara', patientVersion: 1, date, version: 3, windowSource: 'clinic',
  needsRefresh: false, refreshReview: null, medications: [], meetings: [], obligations: [next, first, dose('Extra', null)],
  receivedAdministrations: [], scheduledCarryovers: [], scheduleCarryForward: [],
  scheduleStatus: 'approved', scheduleFrom: null,
};

function setup(
  getDay = () => amara, handle?: (path: string, options?: RequestInit) => Response | Promise<Response>, entry = '/',
  historical?: DayPlan, failSummary?: () => Response | undefined,
) {
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/runtime-config') return Response.json({});
    if (path === '/api/staff/requests') return Response.json([]);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patients') return Response.json(roster);
    if (path === '/api/patient-day-summaries?date=' + previousDate) return Response.json(historical ? [
      { patientId: 'amara', day: historical },
      { patientId: 'basil', day: { ...historical, timezone: clinic.timezone, obligations: [
        { ...first, id: 'basil-first', currentPlannedAt: previousDate + 'T16:00:00Z' },
        { ...next, id: 'basil-early', currentPlannedAt: previousDate + 'T15:00:00Z' },
      ] } },
    ] : [{
      patientId: 'amara', day: { ...amara, date: previousDate, obligations: [dose('Last dose', null)] },
    }]);
    if (path === '/api/patient-day-summaries?date=' + date) return failSummary?.() ?? Response.json([
      { patientId: 'amara', day: getDay() },
      { patientId: 'basil', day: { ...amara, obligations: [dose('Same time', '16:00', 'refused'), dose('Early', '15:00')] } },
      { patientId: 'missing', issue: 'No schedule yet' },
      { patientId: 'unavailable', issue: 'Schedule unavailable' },
      { patientId: 'archived', day: { ...amara, obligations: [dose('Archived', '15:00')] } },
    ]);
    if (path === '/api/patients/amara/days/' + date) return Response.json(getDay());
    return handle?.(path, options) ?? new Response(null, { status: 404 });
  });
  stubSignedInFetch(request);
  render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>);
  return { request, user: userEvent.setup() };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(date + 'T17:00:00Z'));
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});

it('shows historical rounds in the saved day timezone and keeps doses with the same instant in their own local groups', async () => {
  const historical: DayPlan = {
    ...amara, date: previousDate, timezone: 'America/New_York',
    obligations: [{ ...first, currentPlannedAt: previousDate + 'T16:00:00Z' }, dose('Extra', null)],
  };
  const { request, user } = setup(undefined, (path) => path === '/api/patients/amara/days/' + previousDate
    ? Response.json(historical) : new Response(null, { status: 404 }), '/staff/rounds?date=' + previousDate, historical);
  const east = within(await screen.findByRole('region', { name: '11:00 AM · America/New_York' }));
  const west = within(screen.getByRole('region', { name: '8:00 AM' }));
  expect(east.getByRole('link', { name: 'Amara' })).toBeTruthy();
  expect(west.getByRole('link', { name: 'Basil' })).toBeTruthy();
  expect(east.getByText('Past planned time')).toBeTruthy();
  expect(east.queryByText(/Past planned time ·/)).toBeNull();
  expect(east.queryByRole('link', { name: 'Basil' })).toBeNull();
  expect(screen.getAllByRole('heading', { level: 2 }).slice(0, 3).map((heading) =>
    heading.querySelector('time')?.dateTime)).toEqual([
    previousDate + 'T15:00:00.000Z', previousDate + 'T16:00:00.000Z', previousDate + 'T16:00:00.000Z',
  ]);
  expect(within(screen.getByRole('region', { name: 'Unscheduled doses' })).getByText(/Extra tablet.*America\/New_York/)).toBeTruthy();
  const issues = within(screen.getByRole('region', { name: 'Schedules missing or unavailable' }));
  expect(issues.getAllByText('Schedule unavailable', { exact: true })).toHaveLength(2);
  expect(issues.queryByRole('link', { name: 'Amara' })).toBeNull();
  await user.click(east.getByRole('button', { name: /Record outcome/ }));
  expect(request).toHaveBeenCalledWith('/api/patients/amara/days/' + previousDate, expect.anything());
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('opens the selected clinic date from Today and groups all of its planned and unscheduled doses', async () => {
  const { user, request } = setup();
  const link = await screen.findByRole('link', { name: 'Medication rounds' });
  expect(link.getAttribute('href')).toBe('/staff/rounds?date=' + date);
  await user.click(link);
  await screen.findByRole('heading', { name: 'Medication rounds', level: 1 });
  await screen.findByRole('heading', { name: 'Unscheduled doses' });

  expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
    '7:00 AM', '8:00 AM', '12:00 PM', 'Unscheduled doses', 'Schedules missing or unavailable',
  ]);
  const eight = within(screen.getByRole('region', { name: '8:00 AM' }));
  expect(eight.getByRole('link', { name: 'Amara' }).getAttribute('href')).toBe('/patients/amara/schedule?date=' + date + '#dose-First');
  expect(eight.getByText('Refused')).toBeTruthy();
  expect(eight.getAllByRole('button', { name: /Record outcome/ })).toHaveLength(1);
  expect(within(screen.getByRole('region', { name: 'Unscheduled doses' })).getByText(/Extra tablet/)).toBeTruthy();
  expect(screen.getByText('No schedule yet')).toBeTruthy();
  expect(screen.getByText('Schedule unavailable')).toBeTruthy();
  expect(screen.queryByText(/Archived/)).toBeNull();
  expect(request.mock.calls.some(([url]) => String(url).includes('/days/'))).toBe(false);
});

it('browses another clinic date and links to the owner schedule on that date', async () => {
  setup(() => amara, undefined, '/staff/rounds?date=' + date);
  await screen.findByText(/Extra tablet/);
  fireEvent.change(screen.getByLabelText('Clinic date'), { target: { value: previousDate } });
  const unscheduled = within(await screen.findByRole('region', { name: 'Unscheduled doses' }));
  expect(await unscheduled.findByText(/Last dose tablet/)).toBeTruthy();
  expect(unscheduled.getByRole('link', { name: 'Amara' }).getAttribute('href'))
    .toBe('/patients/amara/schedule?date=' + previousDate + '#dose-Last%20dose');
  expect(screen.queryByText(/Extra tablet/)).toBeNull();
});

it('keeps pending doses actionable and distinguishes overdue, delayed and future work', async () => {
  setup(() => ({ ...amara, obligations: [first, { ...first, id: 'delayed', status: 'delayed' },
    { ...first, id: 'cancelled', status: 'cancelled' }, next] }),
    undefined, '/staff/rounds?date=' + date);
  const early = within(await screen.findByRole('region', { name: '8:00 AM' }));
  expect(early.queryByText('Pending')).toBeNull();
  expect(early.getByText('Delayed')).toBeTruthy();
  expect(early.getByText('Cancelled')).toBeTruthy();
  expect(early.getByText('2 of 3 left')).toBeTruthy();
  expect(early.getByText('Past planned time · 1 h')).toBeTruthy();
  expect(early.getAllByRole('button', { name: /Record outcome/ })).toHaveLength(2);
  const later = within(screen.getByRole('region', { name: '12:00 PM' }));
  expect(later.getByText('In 3 h')).toBeTruthy();
});

it('retries an unavailable rounds summary with Refresh rounds', async () => {
  let attempts = 0;
  const { user } = setup(undefined, undefined, '/staff/rounds?date=' + date, undefined, () => attempts++ === 0
    ? Response.json({ message: 'Summary unavailable.' }, { status: 503 }) : undefined);
  expect((await screen.findByRole('alert')).textContent).toContain('Summary unavailable.');
  await user.click(screen.getByRole('button', { name: 'Refresh rounds' }));
  expect(await screen.findByRole('region', { name: '8:00 AM' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

it.each([
  { scenario: 'a clean save', stale: false, retry: false },
  { scenario: 'a stale outcome write', stale: true, retry: false },
  { scenario: 'a temporary scheduling failure', stale: false, retry: true },
  { scenario: 'a missed dose and manual recalculation', stale: false, retry: false, missed: true },
])('refreshes the clinic list after $scenario', async ({ stale, retry, missed }) => {
  const eventPath = '/api/doses/First/events';
  const outcome: AdministrationEvent = {
    id: 'event', obligationId: first.id, kind: 'recorded', status: missed ? 'missed' : 'given',
    occurredAt: missed ? null : date + 'T17:00:00Z', receivingDate: missed ? null : date,
    plannedAt: first.currentPlannedAt, recordedAt: date + 'T17:00:00Z',
    staffDisplayName: 'Test Doctor', reason: 'draft note', supersedesEventId: null, discrepancies: [],
  };
  let day = amara;
  const recorded = { ...first, status: outcome.status };
  let resolvePreview!: (response: Response) => void;
  const preview = new Promise<Response>((resolve) => { resolvePreview = resolve; });
  let previews = 0;
  const proposal = () => Response.json({
    id: 'proposal', result: { status: 'optimal', inputVersion: day.version, unresolved: [], assignments: [], conflicts: [] },
  });
  const { user, request } = setup(() => day, (path, options) => {
    if (path === eventPath && options?.method === 'POST') {
      if (stale && day.version === 3) {
        day = { ...day, version: 4 };
        return Response.json({ message: 'Day changed.' }, { status: 409 });
      }
      day = { ...day, version: day.version + 1, scheduleStatus: 'needs-review', obligations: [recorded, next] };
      return Response.json({ event: outcome, obligation: recorded, ownerDayVersion: day.version, scheduleStatusBeforeRecord: 'approved' });
    }
    if (path === eventPath) return Response.json({
      ownerDay: day, obligation: first, latestEventId: null, effectiveEventId: null, receivingDays: [], events: [],
    } satisfies AdministrationHistory);
    if (path === '/api/days/day-amara/schedule-preview') return previews++ ? proposal() : preview;
    if (path === '/api/days/day-amara/schedule-apply') {
      day = { ...day, version: day.version + 1, scheduleStatus: 'approved',
        obligations: [recorded, { ...next, currentPlannedAt: date + 'T21:30:00Z' }] };
      return Response.json(day);
    }
    return new Response(null, { status: 404 });
  }, '/staff/rounds?date=' + date);

  const group = within(await screen.findByRole('region', { name: '8:00 AM' }));
  await user.click(group.getByRole('button', { name: /Record outcome/ }));
  const modal = within(await screen.findByRole('dialog'));
  expect(screen.getByLabelText<HTMLInputElement>('Clinic date').disabled).toBe(true);
  if (missed) await user.selectOptions(await modal.findByLabelText('Outcome'), 'missed');
  await user.type(await modal.findByLabelText('Notes (optional)'), outcome.reason!);
  await user.click(modal.getByRole('button', { name: 'Save outcome' }));
  if (stale) {
    await modal.findByText(/This dose record changed/);
    expect(modal.getByLabelText<HTMLTextAreaElement>('Notes (optional)').value).toBe(outcome.reason);
    await waitFor(() => expect(modal.getByRole<HTMLButtonElement>('button', { name: 'Save outcome' }).matches(':disabled')).toBe(false));
    await user.click(modal.getByRole('button', { name: 'Save outcome' }));
  }

  expect(screen.queryByRole('dialog')).toBeNull();
  if (missed) await user.click(await screen.findByRole('button', { name: 'Recalculate all remaining doses' }));
  await screen.findByText('Updating the remaining schedule…');
  expect(screen.getByLabelText<HTMLInputElement>('Clinic date').disabled).toBe(true);
  const inputVersion = day.version;
  await act(async () => resolvePreview(retry
    ? Response.json({ message: 'Scheduler unavailable.' }, { status: 503 })
    : proposal()));
  if (retry) {
    const review = within(await screen.findByRole('region', { name: 'Schedule update' }));
    expect(review.getByText('Scheduler unavailable.')).toBeTruthy();
    await within(screen.getByRole('region', { name: '8:00 AM' })).findByText('Given');
    await user.click(review.getByRole('button', { name: 'Retry schedule update' }));
  }
  const moved = within(await screen.findByRole('region', { name: '1:30 PM' }));
  expect(moved.getByText(/Next tablet/)).toBeTruthy();
  await screen.findByText('Schedule updated · 1 dose moved');
  expect(screen.getByLabelText<HTMLInputElement>('Clinic date').disabled).toBe(false);
  expect(within(screen.getByRole('region', { name: '8:00 AM' })).getByText(missed ? 'Missed' : 'Given')).toBeTruthy();

  const calls = request.mock.calls;
  const writes = calls.filter(([, options]) => options?.method === 'POST')
    .map(([path, options]) => ({ path, body: JSON.parse(String(options?.body)) }));
  expect(calls.findIndex(([path]) => path === '/api/patients/amara/days/' + date)).toBeLessThan(calls.findIndex(([path]) => path === eventPath));
  expect(writes).toMatchObject([
    ...(stale ? [{ path: eventPath, body: { expectedVersion: 3 } }] : []),
    { path: eventPath, body: { status: outcome.status, expectedVersion: stale ? 4 : 3, reason: outcome.reason } },
    { path: '/api/days/day-amara/schedule-preview', body: {
      expectedVersion: inputVersion, ...(missed ? { remainingOnly: true } : { administrationEventId: 'event' }),
    } },
    ...(retry ? [{ path: '/api/days/day-amara/schedule-preview', body: { expectedVersion: inputVersion, administrationEventId: 'event' } }] : []),
    { path: '/api/days/day-amara/schedule-apply', body: { expectedVersion: inputVersion, proposalId: 'proposal' } },
  ]);
});

const roundsPage = '/staff/rounds?date=' + date;
const given = (id: string, at: string) => dose(id, at, 'given');

function visibleRounds() {
  return [...document.querySelectorAll('.rounds-page h2')]
    .filter((heading) => !heading.closest('.rounds-finished') && heading.querySelector('time'))
    .map((heading) => heading.textContent);
}

it.each([
  { scenario: 'a morning', time: '14:00', recorded: [], late: 0 },
  { scenario: 'an evening with nothing late', time: '19:30', recorded: ['15:00', '16:00'], late: 0 },
])('opens $scenario at the first round with work', async ({ time, recorded }) => {
  vi.setSystemTime(new Date(date + 'T' + time + ':00Z'));
  const at = (hour: string) => dose('At ' + hour, hour, recorded.includes(hour) ? 'given' : 'pending');
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json(roster.slice(0, 1));
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patient-day-summaries?date=' + date) return Response.json([
      { patientId: 'amara', day: { ...amara, obligations: [at('15:00'), at('16:00'), at('20:00')] } },
    ]);
    return Response.json(path === '/api/staff/requests' ? [] : {});
  }));
  render(<MemoryRouter initialEntries={[roundsPage]}><App /></MemoryRouter>);
  await screen.findByRole('region', { name: '12:00 PM' });
  expect(visibleRounds()).toEqual(recorded.length ? ['12:00 PM'] : ['7:00 AM', '8:00 AM', '12:00 PM']);
  expect(Boolean(screen.queryByText('Finished rounds'))).toBe(recorded.length > 0);
});

it('folds finished rounds into one closed row and finished doses inside an unfinished round', async () => {
  setup(() => ({ ...amara, obligations: [given('Done early', '14:00'), given('Done later', '18:00'), first,
    given('Beside', '16:00'), next] }), undefined, roundsPage);
  const summary = await screen.findByText('Finished rounds');
  const fold = summary.closest('details')!;
  expect(fold.open).toBe(false);
  expect(fold.querySelector('summary')!.textContent).toBe('Finished rounds · 2, 6:00 AM to 10:00 AM');
  expect(within(fold).getAllByRole('heading').map((heading) => heading.textContent)).toEqual(['6:00 AM', '10:00 AM']);
  expect(within(fold).getAllByText('1 dose')).toHaveLength(2);
  expect(visibleRounds()).toEqual(['7:00 AM', '8:00 AM', '12:00 PM']);
  const eight = screen.getByRole('region', { name: '8:00 AM' });
  const done = eight.querySelector('details')!;
  expect(done.open).toBe(false);
  expect(done.querySelector('summary')!.textContent).toBe('2 finished doses');
  expect(within(done).getByText(/Beside tablet/)).toBeTruthy();
  expect(within(done).queryByRole('button')).toBeNull();
  expect(screen.queryByText('Every planned dose on this date has an outcome.')).toBeNull();
});

it.each([
  { scenario: 'today', day: date, entry: roundsPage },
  { scenario: 'a past date', day: previousDate, entry: '/staff/rounds?date=' + previousDate },
])('says when every planned dose has an outcome on $scenario', async ({ day, entry }) => {
  const recorded: DayPlan = { ...amara, date: day, obligations: [{ ...first, status: 'given', currentPlannedAt: day + 'T16:00:00Z' }] };
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json(roster.slice(0, 1));
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patient-day-summaries?date=' + day) return Response.json([{ patientId: 'amara', day: recorded }]);
    return Response.json(path === '/api/staff/requests' ? [] : {});
  }));
  render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>);
  expect(await screen.findByText('Every planned dose on this date has an outcome.')).toBeTruthy();
  expect(screen.getByText('Finished rounds').closest('details')!.querySelector('summary')!.textContent)
    .toBe('Finished rounds · 1, 8:00 AM');
  expect(visibleRounds()).toEqual([]);
});

it('keeps a round finished during the visit in place and focuses its heading', async () => {
  let day: DayPlan = { ...amara, obligations: [first, next] };
  const { user } = setup(() => day, (path, options) => {
    if (path === '/api/doses/First/events' && options?.method === 'POST') {
      day = { ...day, version: 4, obligations: [{ ...first, status: 'given' }, next] };
      return Response.json({
        event: { id: 'event', status: 'given', occurredAt: date + 'T17:00:00Z', receivingDate: date }, obligation: day.obligations[0], ownerDayVersion: 4,
        scheduleStatusBeforeRecord: 'approved',
      });
    }
    if (path === '/api/doses/First/events') return Response.json({
      ownerDay: day, obligation: first, latestEventId: null, effectiveEventId: null, receivingDays: [], events: [],
    } satisfies AdministrationHistory);
    return new Response(null, { status: 404 });
  }, roundsPage);
  const button = () => screen.getByRole('button', { name: 'Record outcome for Amara · First tablet · Dose 1' });
  await screen.findByRole('region', { name: '8:00 AM' });
  await user.click(button());
  await user.click(await screen.findByRole('button', { name: 'Close' }));
  await waitFor(() => expect(document.activeElement).toBe(button()));

  await user.click(button());
  const dialog = within(await screen.findByRole('dialog'));
  await user.click(await dialog.findByRole('button', { name: 'Save outcome' }));
  const eight = screen.getByRole('region', { name: '8:00 AM' });
  await waitFor(() => expect(document.activeElement).toBe(within(eight).getByRole('heading')));
  await within(eight).findByText('Given');
  expect(within(eight).queryByRole('button', { name: /Amara/ })).toBeNull();
  expect(eight.closest('.rounds-finished')).toBeNull();
  // Only what was finished when the page opened stays folded.
  expect(eight.querySelector('details')!.textContent).not.toContain('Amara');
});

// One or more of Amara's days on their own, with whatever writes the test needs.
function setupAmara(
  getDay: () => DayPlan, handle?: (path: string, options?: RequestInit) => Response | Promise<Response> | undefined,
  entry = roundsPage, patients = roster.slice(0, 1),
) {
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/clinic-settings') return Response.json(clinic);
    if (path === '/api/patients') return Response.json(patients);
    if (path.startsWith('/api/patient-day-summaries?')) return Response.json([{ patientId: 'amara', day: getDay() }]);
    const handled = await handle?.(path, options);
    if (handled) return handled;
    if (path === '/api/patients/amara/days/' + date) return Response.json(getDay());
    if (path.startsWith('/api/doses/')) return Response.json({
      ownerDay: getDay(), obligation: getDay().obligations[0]!, latestEventId: null, effectiveEventId: null,
      receivingDays: [], events: [],
    } satisfies AdministrationHistory);
    return Response.json(path === '/api/staff/requests' ? [] : {});
  });
  stubSignedInFetch(request);
  render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>);
  return { request, user: userEvent.setup() };
}

const recordName = (ordinal = 'First') => ({ name: 'Record outcome for Amara · ' + ordinal + ' tablet · Dose 1' });
const everyDose = 'Every planned dose on this date has an outcome.';

it('disables a cancelled dose again while a recalculation runs', async () => {
  const day: DayPlan = { ...amara, scheduleStatus: 'needs-review', obligations: [first] };
  const { user } = setupAmara(() => day, (path) => path === '/api/days/day-amara/schedule-preview'
    ? new Promise<Response>(() => undefined) : undefined);
  const button = await screen.findByRole<HTMLButtonElement>('button', recordName());
  await user.click(button);
  await user.click(await screen.findByRole('button', { name: 'Close' }));
  await user.click(await screen.findByRole('button', { name: 'Recalculate all remaining doses' }));
  await screen.findByText('Updating the remaining schedule…');
  expect(button.disabled).toBe(true);
});

it('keeps a round that a refresh reopened in place after it is recorded', async () => {
  let day: DayPlan = { ...amara, obligations: [given('First', '16:00'), next] };
  const { user } = setupAmara(() => day, (path, options) => {
    if (path !== '/api/doses/First/events' || options?.method !== 'POST') return undefined;
    day = { ...day, version: 5, obligations: [{ ...first, status: 'given' }, next] };
    return Response.json({
      event: { id: 'event', status: 'given', occurredAt: date + 'T17:00:00Z', receivingDate: date },
      obligation: day.obligations[0], ownerDayVersion: 5, scheduleStatusBeforeRecord: 'approved',
    });
  });
  await screen.findByText('Finished rounds');
  day = { ...day, version: 4, obligations: [first, next] };
  await user.click(screen.getByRole('button', { name: 'Refresh rounds' }));
  await user.click(await screen.findByRole('button', recordName()));
  await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Save outcome' }));
  await screen.findByText('Given');
  const eight = screen.getByRole('region', { name: '8:00 AM' });
  expect(eight.closest('.rounds-finished')).toBeNull();
  expect(screen.queryByText('Finished rounds')).toBeNull();
});

it('leaves a round with only a delayed dose unfolded', async () => {
  setupAmara(() => ({ ...amara, obligations: [{ ...first, status: 'delayed' }] }));
  expect((await screen.findByRole('region', { name: '8:00 AM' })).querySelector('details')).toBeNull();
  expect(screen.queryByText('Finished rounds')).toBeNull();
  expect(screen.queryByText(everyDose)).toBeNull();
});

it.each([
  { scenario: 'a patient has no schedule', obligations: [given('First', '16:00')], patients: roster.slice(0, 2) },
  { scenario: 'an unscheduled dose has no outcome', obligations: [given('First', '16:00'), dose('Extra', null)], patients: roster.slice(0, 1) },
])('does not say every dose has an outcome when $scenario', async ({ obligations, patients }) => {
  setupAmara(() => ({ ...amara, obligations }), undefined, roundsPage, patients);
  await screen.findByText('Finished rounds');
  expect(screen.queryByText(everyDose)).toBeNull();
});

it('focuses the page heading when saving takes the section away', async () => {
  let day: DayPlan = { ...amara, obligations: [first, next] };
  const { user } = setupAmara(() => day, (path, options) => {
    if (path !== '/api/doses/First/events' || options?.method !== 'POST') return undefined;
    day = { ...day, version: 4, obligations: [next] };
    return Response.json({
      event: { id: 'event', status: 'given', occurredAt: date + 'T17:00:00Z', receivingDate: date },
      obligation: { ...first, status: 'given' }, ownerDayVersion: 4, scheduleStatusBeforeRecord: 'approved',
    });
  });
  await user.click(await screen.findByRole('button', recordName()));
  await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: 'Save outcome' }));
  await waitFor(() => expect(screen.queryByRole('region', { name: '8:00 AM' })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 })));
});

it('keeps both rounds of a repeated hour apart', async () => {
  const repeated = '2026-11-01';
  setupAmara(() => ({ ...amara, date: repeated, obligations: [
    { ...first, currentPlannedAt: repeated + 'T08:30:00Z', status: 'given' },
    { ...next, currentPlannedAt: repeated + 'T09:30:00Z' },
  ] }), undefined, '/staff/rounds?date=' + repeated);
  await screen.findByText('Finished rounds');
  const times = [...document.querySelectorAll('.rounds-page h2 time')];
  expect(times.map((time) => time.getAttribute('datetime')))
    .toEqual([repeated + 'T08:30:00.000Z', repeated + 'T09:30:00.000Z']);
  expect(new Set(times.map((time) => time.textContent)).size).toBe(2);
});

it('keeps the date the page opened with after midnight', async () => {
  vi.setSystemTime(new Date('2026-11-25T07:59:00Z'));
  const { user, request } = setupAmara(() => ({ ...amara, obligations: [first] }), undefined, '/staff/rounds');
  const button = await screen.findByRole('button', recordName());
  vi.setSystemTime(new Date('2026-11-25T08:01:00Z'));
  await user.click(button);
  await screen.findByRole('dialog');
  expect(screen.getByLabelText<HTMLInputElement>('Clinic date').value).toBe(date);
  expect(request.mock.calls.some(([url]) => String(url).includes('2026-11-25'))).toBe(false);
});
