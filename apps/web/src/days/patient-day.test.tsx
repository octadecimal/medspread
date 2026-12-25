import { MemoryRouter } from 'react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AdministrationEvent, AdministrationHistory, AssignedMeeting, DayPlan, DoseObligation, RegimenMedication } from '@medspread/contracts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ScheduleProblems } from './schedule-problems';
import { Timeline } from './timeline';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';
import { DaySettings, DayWorkspace } from './day-settings';

const medication: RegimenMedication = {
  medicationId: 'med', regimenStartAt: null,
  rules: {
    name: 'Example tablet', strengthForm: 'Test form', doseInstructions: 'One test unit', requiredCount: 1,
    dailyMaximum: 2, allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  },
};
const dose: DoseObligation = {
  id: 'dose', dayMedicationId: 'med-on-day', ordinal: 1, medication, status: 'pending',
  originalScheduledAt: null, currentPlannedAt: null, pinnedAt: null, cancellationReason: null,
};
const date = '2026-11-24';
const initialDay: DayPlan = {
  id: 'day', patientId: 'patient', patientVersion: 1, date, version: 1, timezone: 'America/Los_Angeles',
  medicationWindow: { start: '08:00', end: '19:00' }, windowSource: 'clinic', medications: [],
  meetings: [], obligations: [dose], receivedAdministrations: [], scheduledCarryovers: [],
  scheduleCarryForward: [], scheduleStatus: 'draft', scheduleFrom: null, needsRefresh: false, refreshReview: null,
};

beforeEach(() => {
  // jsdom has no native modal implementation.
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup(handler: (path: string, options?: RequestInit) => Response | Promise<Response>, getDay = () => initialDay) {
  vi.setSystemTime(new Date(getDay().date + 'T17:00:00Z'));
  const user = userEvent.setup();
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([{ id: 'patient', name: 'Example patient', version: 1 }]);
    if (path === '/api/clinic-settings') return Response.json(initialDay);
    if (path.startsWith('/api/patient-day-summaries?date=')) return Response.json([{ patientId: 'patient', day: getDay() }]);
    if (path === '/api/patients/patient/days/' + getDay().date) return Response.json(getDay());
    return handler(path, options);
  });
  stubSignedInFetch(request);
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  return { user, request, open: async () => user.click(await screen.findByRole('link', { name: /^Example patient/ })) };
}

it('does not clear a stored regimen start when editing visible medication details', async () => {
  const user = userEvent.setup();
  const entry = { ...medication, regimenStartAt: '2026-11-24T08:00:00Z' };
  const save = vi.fn().mockResolvedValue(true);
  stubSignedInFetch(vi.fn().mockResolvedValue(Response.json([])));
  render(<DaySettings section="Medications" day={initialDay} revision="1" medications={[entry]} meetings={[]} archived={false}
    reload={vi.fn()} save={save} />);
  await user.click(screen.getByRole('button', { name: 'Edit Example tablet' }));
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Updated tablet');
  await user.click(screen.getByRole('button', { name: 'Save medication' }));
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![0]).not.toHaveProperty('regimenStartAt');
  expect(save.mock.calls[0]![0].value.name).toBe('Updated tablet');
});

it.each([
  { stored: undefined, initial: '', chosen: 'prefer-start', saved: 'prefer-start', clinic: 'any', label: 'any time in window' },
  { stored: 'prefer-start', initial: 'prefer-start', chosen: 'any', saved: 'any', clinic: 'prefer-start', label: 'prefer start of window' },
  { stored: 'any', initial: 'any', chosen: '', saved: null, clinic: 'any', label: 'any time in window' },
] as const)('shows the explicit timing override $stored and saves $saved', async ({ stored, initial, chosen, saved, clinic, label }) => {
  const user = userEvent.setup();
  const entry = { ...medication, rules: { ...medication.rules, windowTimingPreference: 'prefer-start' as const, ...(stored && { windowTimingOverride: stored }) } };
  const save = vi.fn().mockResolvedValue(true);
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([
    { ...medication.rules, id: medication.medicationId, archivedAt: null, windowTimingPreference: clinic },
  ])));
  render(<DaySettings section="Medications" day={initialDay} revision="1" medications={[entry]} meetings={[]} archived={false}
    reload={vi.fn()} save={save} />);
  await user.click(screen.getByRole('button', { name: 'Edit Example tablet' }));
  await user.click(await screen.findByRole('tab', { name: 'Timing' }));
  const preference = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Window timing preference' });
  expect(preference.value).toBe(initial);
  expect(Array.from(preference.options, (option) => option.textContent)).toEqual([
    'Follow clinic default (' + label + ')', 'Prefer start of window for this patient', 'Any time in window for this patient',
  ]);
  await user.selectOptions(preference, chosen);
  await user.click(screen.getByRole('tab', { name: 'Basics' }));
  await user.click(screen.getByRole('button', { name: 'Save medication' }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ windowTimingOverride: saved, value: medication.rules }), expect.any(Function));
});

it('uses the current clinic default and patient override wording in the refresh summary', async () => {
  const user = userEvent.setup();
  const before: RegimenMedication = { ...medication, rules: { ...medication.rules, windowTimingPreference: 'prefer-start' } };
  const after: RegimenMedication = { ...medication, rules: { ...medication.rules, windowTimingOverride: 'prefer-start' } };
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json([
    { ...medication.rules, id: medication.medicationId, archivedAt: null, windowTimingPreference: 'any' },
  ])));
  const day: DayPlan = { ...initialDay, needsRefresh: true, refreshReview: {
    token: 'refresh', changes: [{ kind: 'medication', before, after }],
  } };
  render(<DaySettings section="Settings" day={day} revision="1" medications={[before]} meetings={[]} archived={false}
    reload={vi.fn()} save={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Review refresh' }));
  await screen.findByText('Window timing preference · Follow clinic default (any time in window)');
  expect(screen.getByText('Window timing preference · Prefer start of window for this patient')).toBeTruthy();
});

it('shows template weekdays when reviewing an inherited event change', async () => {
  const user = userEvent.setup();
  const before: AssignedMeeting = { meetingId: 'event', rules: { name: 'Group', startTime: '09:00', durationMinutes: 30 } };
  const after: AssignedMeeting = { ...before, rules: { ...before.rules, weekdays: [1, 2, 3, 4, 5] } };
  const day: DayPlan = { ...initialDay, needsRefresh: true, refreshReview: {
    token: 'refresh', changes: [{ kind: 'meeting', before, after }],
  } };
  render(<DaySettings section="Meetings" day={day} revision="1" medications={[]} meetings={[before]} archived={false}
    reload={vi.fn()} save={vi.fn()} />);
  await user.click(screen.getByRole('button', { name: 'Review refresh' }));
  expect(screen.getByText('Group · 9:00 AM · 30 min · Every day')).toBeTruthy();
  expect(screen.getByText('Group · 9:00 AM · 30 min · Weekdays')).toBeTruthy();
});

it.each([
  { section: 'Medications', kind: 'medication', trigger: 'Add medication', row: { id: medication.medicationId, ...medication.rules } },
  { section: 'Meetings', kind: 'event', trigger: 'Assign from template', row: { id: 'meeting', name: 'Therapy', startTime: '09:00', durationMinutes: 30 } },
] as const)('explains empty $section choices and keeps unavailable assignments from saving', async ({ section, kind, trigger, row }) => {
  const user = userEvent.setup();
  const save = vi.fn();
  const catalogUrl = '/' + section.toLowerCase();
  const plural = kind === 'event' ? 'events' : 'medications';
  let finishCatalog!: (response: Response) => void;
  const catalog = vi.fn<typeof fetch>()
    .mockImplementationOnce(() => new Promise((resolve) => { finishCatalog = resolve; }))
    .mockResolvedValueOnce(Response.json([{ ...row, archivedAt: '2026-01-01T00:00:00Z' }]))
    .mockResolvedValueOnce(Response.json([{ ...row, archivedAt: null }]));
  stubSignedInFetch(catalog);
  const assignedMeeting = { meetingId: 'meeting', rules: { name: 'Therapy', startTime: '09:00', durationMinutes: 30 } };
  render(<MemoryRouter><DaySettings section={section} day={initialDay} revision="1" medications={[medication]}
    meetings={[assignedMeeting]} archived={false} reload={vi.fn()} save={save} /></MemoryRouter>);

  await user.click(screen.getByRole('button', { name: trigger }));
  await screen.findByText('Loading catalog…');
  expect(screen.queryByRole('button', { name: 'Save ' + kind })).toBeNull();
  finishCatalog(Response.json({ message: 'Catalog unavailable.' }, { status: 503 }));
  await screen.findByText('Catalog unavailable.');
  expect(screen.queryByRole('link', { name: 'Open ' + kind + ' catalog' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save ' + kind })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  await screen.findByText('There are no active ' + plural + ' in the catalog.');
  expect(screen.getByRole('link', { name: 'Open ' + kind + ' catalog' }).getAttribute('href')).toBe(catalogUrl);
  expect(screen.queryByRole('button', { name: 'Save ' + kind })).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: trigger }));
  await screen.findByText('All active ' + plural + ' are already assigned.');
  expect(screen.queryByRole('link', { name: 'Open ' + kind + ' catalog' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Save ' + kind })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it('allows one-click generation of the full day after creating a previously missing patient day', async () => {
  const user = userEvent.setup();
  const dayPath = '/api/patients/patient/days/' + date;
  const generatedDay = {
    ...initialDay, version: 2, scheduleStatus: 'approved',
    obligations: [{ ...dose, currentPlannedAt: '2026-11-24T16:00:00Z' }],
  };
  let saved = false;
  const request = vi.fn<typeof fetch>(async (input, options) => {
    if (input === dayPath) {
      if (saved) return Response.json(generatedDay);
      return options?.method === 'POST' ? Response.json(initialDay, { status: 201 })
        : Response.json({ message: 'Patient day not found.' }, { status: 404 });
    }
    if (input === '/api/days/day/schedule-preview') return Response.json({ id: 'proposal', result: {
      status: 'optimal', optimalityProven: true, inputVersion: initialDay.version, assignments: [{ obligationId: 'dose', scheduledAt: '2026-11-24T16:00:00Z' }], unresolved: [],
      conflicts: [], discrepancies: [], carryForward: [],
    } });
    if (input === '/api/days/day/schedule-apply') {
      saved = true;
      return Response.json(generatedDay);
    }
    return Response.json({ version: 1, medications: [], meetings: [] });
  });
  stubSignedInFetch(request);
  render(<MemoryRouter>
    <DayWorkspace patient={{ id: 'patient', name: 'Example patient', username: 'example.patient', version: 1, medicationWindow: null, archivedAt: null }}
      date={date} active="Schedule" canCreate onPatientChanged={vi.fn()} />
  </MemoryRouter>);

  await screen.findByText('No plan exists for this date.');
  await user.click(screen.getByRole('button', { name: 'Create patient day' }));
  await screen.findByText('No schedule generated');
  expect(screen.queryByRole('alert')).toBeNull();
  const generate = screen.getByRole<HTMLButtonElement>('button', { name: 'Generate schedule' });
  expect(generate.disabled).toBe(false);
  expect(request.mock.calls.filter(([path]) => path === dayPath)).toHaveLength(2);
  await user.click(generate);
  await screen.findByText('Schedule ready');
  await screen.findByText('Proven optimal schedule');
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  expect(timeline.getByText((_, element) => element?.textContent === '8:00 AM', { selector: '.timeline-slot-heading' })).toBeTruthy();
  expect(request.mock.calls.filter(([path]) => path === '/api/days/day/schedule-apply')).toHaveLength(1);
});

it('enables creation of a missing patient day when clinic settings load', async () => {
  let finishClinic!: (response: Response) => void;
  const clinicSettings = new Promise<Response>((resolve) => { finishClinic = resolve; });
  stubSignedInFetch(vi.fn(async (input) => {
    if (input === '/api/patients') return Response.json([{ id: 'patient', name: 'Example patient', version: 1 }]);
    if (input === '/api/clinic-settings') return clinicSettings;
    if (input === '/api/patients/patient/days/' + date) return Response.json({ message: 'Patient day not found.' }, { status: 404 });
    if (String(input).includes('/regimen/')) return Response.json({ version: 1, medications: [] });
    if (String(input).includes('/meetings/')) return Response.json({ version: 1, meetings: [] });
    return Response.json({});
  }));
  render(<MemoryRouter initialEntries={['/patients/patient/schedule?date=' + date]}><App /></MemoryRouter>);

  await screen.findByText('No plan exists for this date.');
  expect(await screen.findByText('Loading clinic settings…')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create patient day' })).toBeNull();
  finishClinic(Response.json({ timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } }));
  expect((await screen.findByRole<HTMLButtonElement>('button', { name: 'Create patient day' })).disabled).toBe(false);
});

it('explains why an archived patient cannot create a missing day', async () => {
  const request = vi.fn<typeof fetch>(async (input) => {
    if (input === '/api/patients/patient/days/' + date) return Response.json({ message: 'Patient day not found.' }, { status: 404 });
    return Response.json({ version: 1, medications: [], meetings: [] });
  });
  stubSignedInFetch(request);
  render(<MemoryRouter>
    <DayWorkspace patient={{ id: 'patient', name: 'Example patient', username: 'example.patient', version: 1, medicationWindow: null,
      archivedAt: '2026-11-24T00:00:00Z' }} date={date} active="Schedule" canCreate onPatientChanged={vi.fn()} />
  </MemoryRouter>);

  await screen.findByText('No plan exists for this date.');
  expect(await screen.findByText('Archived patients cannot have new days created.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Create patient day' })).toBeNull();
  expect(request.mock.calls.some(([path, options]) => String(path).endsWith('/days/' + date) && options?.method === 'POST')).toBe(false);
});

it('mounts the timeline on first visiting Schedule and keeps its rows across tab changes', async () => {
  const user = userEvent.setup();
  stubSignedInFetch(async (input) => {
    const path = String(input);
    if (path === '/api/patients') return Response.json([{ id: 'patient', name: 'Example patient', version: 1 }]);
    if (path === '/api/clinic-settings' || path.endsWith('/days/' + date)) return Response.json(initialDay);
    return new Response(null, { status: 404 });
  });
  render(<MemoryRouter initialEntries={['/patients/patient/medications?date=' + date]}><App /></MemoryRouter>);
  await screen.findByRole('heading', { name: 'Day regimen' });
  expect(screen.queryByText('Daily timeline')).toBeNull();

  await user.click(screen.getByRole('tab', { name: 'Schedule' }));
  const timeline = await screen.findByRole('region', { name: 'Daily timeline' });
  const row = within(timeline).getByText('Example tablet');
  await user.click(screen.getByRole('tab', { name: 'Medications' }));
  await user.click(screen.getByRole('tab', { name: 'Schedule' }));
  expect(within(timeline).getByText('Example tablet')).toBe(row);
});

it('orders planned doses by instant and keeps repeated local times distinguishable', async () => {
  const day = { ...initialDay, date: '2026-11-01', obligations: [
    { ...dose, id: 'late', ordinal: 1, currentPlannedAt: '2026-11-01T09:30:00Z' },
    { ...dose, id: 'normal', ordinal: 2, currentPlannedAt: '2026-11-01T10:00:00Z' },
    { ...dose, id: 'legacy', ordinal: 3, currentPlannedAt: '2026-11-01T06:30:00Z' },
    { ...dose, id: 'early', ordinal: 4, currentPlannedAt: '2026-11-01T08:30:00Z' },
    { ...dose, id: 'pending', ordinal: 5 },
  ] };
  const { open } = setup(() => Response.json(null, { status: 404 }), () => day);
  await open();
  const list = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  const planned = ['2026-10-31 11:30 PM -07:00', '1:30 AM -07:00', '1:30 AM -08:00', '2:00 AM'];
  expect(list.getAllByText(/^(Planned|Unscheduled)/).map(({ textContent }) => textContent))
    .toEqual([...planned.map((at) => 'Planned ' + at), 'Unscheduled']);
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  expect(timeline.getAllByText((_, element) => planned.includes(element?.textContent ?? ''),
    { selector: '.timeline-slot-heading' }).map(({ textContent }) => textContent)).toEqual(planned);
});

it('offers Given, Missed, and Refused shortcuts and focuses the administration dialog', async () => {
  const { user, open } = setup(() => Response.json({ ownerDay: initialDay, obligation: dose, latestEventId: null,
    effectiveEventId: null, receivingDays: [], events: [] }));
  await open();
  const list = await screen.findByRole('region', { name: 'Daily timeline' });
  expect(screen.queryByRole('heading', { name: 'Dose checklist' })).toBeNull();
  expect(screen.getAllByRole('heading', { name: 'Example tablet · Dose 1' })).toHaveLength(1);
  const row = within(list).getByRole('listitem', { name: 'Example tablet · Dose 1', description: /Unscheduled.*Not recorded yet/ });
  expect(within(row).getByText('Test form · One test unit')).toBeTruthy();
  expect(within(row).queryByText('Pending')).toBeNull();
  for (const name of ['Given', 'Missed', 'Refused']) {
    expect(within(list).getByRole('button', { name })).toBeTruthy();
  }
  expect(within(list).queryByRole('button', { name: 'Delayed' })).toBeNull();
  const viewRecord = within(list).getByRole('button', { name: 'View record' });
  expect(within(list).getByTitle('View record')).toBe(viewRecord);
  expect(viewRecord.textContent).toBe('');
  const trigger = within(list).getByRole('button', { name: 'Given' });
  await user.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: 'Record outcome' });
  expect(within(dialog).getByRole('heading', { name: 'Record outcome' })).toBe(document.activeElement);
  const hour = await within(dialog).findByLabelText<HTMLInputElement>('Given at hour');
  expect(hour.value).toBe('9');
  expect(within(dialog).getByLabelText<HTMLInputElement>('Given at minute').value).toBe('00');
  expect(within(dialog).getByLabelText<HTMLSelectElement>('Given at AM/PM').value).toBe('AM');
  expect(within(dialog).queryByLabelText('Staff display name')).toBeNull();
  expect(within(dialog).getByLabelText<HTMLTextAreaElement>('Notes (optional)').required).toBe(false);
  await user.click(within(dialog).getByRole('button', { name: 'Close' }));
  expect(document.activeElement).toBe(trigger);
});

it('defaults to the clinic time on first selecting Given and retains the edited time across outcome changes', async () => {
  const { user, open } = setup(() => Response.json(history()));
  await open();
  const timeline = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  vi.setSystemTime(new Date(date + 'T19:59:00Z'));
  await user.click(timeline.getByRole('button', { name: 'Missed' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Record outcome' }));
  const outcome = await dialog.findByRole<HTMLSelectElement>('combobox', { name: 'Outcome' });
  expect(outcome.value).toBe('missed');

  vi.setSystemTime(new Date(date + 'T20:01:00Z'));
  await user.selectOptions(outcome, 'given');
  const hour = dialog.getByLabelText<HTMLInputElement>('Given at hour');
  const minute = dialog.getByLabelText<HTMLInputElement>('Given at minute');
  const period = dialog.getByLabelText<HTMLSelectElement>('Given at AM/PM');
  expect(period.value).toBe('PM');
  expect(hour.value).toBe('12');
  expect(minute.value).toBe('01');

  fireEvent.change(hour, { target: { value: '10' } });
  await user.selectOptions(period, 'AM');
  await user.selectOptions(outcome, 'refused');
  await user.selectOptions(outcome, 'given');
  expect(dialog.getByLabelText<HTMLInputElement>('Given at hour').value).toBe('10');
  expect(dialog.getByLabelText<HTMLSelectElement>('Given at AM/PM').value).toBe('AM');
});

it('blocks infeasible results and requires another generate after a stale response', async () => {
  let feasible = false;
  let day: DayPlan = { ...initialDay, medications: [{ ...medication, id: 'med-on-day', source: 'day' }] };
  let applies = 0;
  const { user, request, open } = setup((path) => {
    if (path.endsWith('/schedule-apply')) {
      applies += 1;
      if (applies === 1) {
        day = { ...day, version: 2, scheduleStatus: 'needs-review' };
        return Response.json({ message: 'Scheduling context changed.', currentVersion: 2 }, { status: 409 });
      }
      day = { ...day, version: 3, scheduleStatus: 'approved' };
      return Response.json(day);
    }
    return Response.json({ id: 'proposal', result: {
      status: feasible ? 'feasible' : 'infeasible', optimalityProven: false, inputVersion: day.version,
      assignments: feasible ? [{ obligationId: 'dose', scheduledAt: '2026-11-24T18:30:00Z', previousAt: null,
        localTime: '10:30', offset: '-08:00', ownerDayId: 'day' }] : [],
      unresolved: feasible ? [] : ['dose'],
      conflicts: feasible ? [] : [{ ruleId: 'meeting', message: 'Meeting blocks the required slot.', medicationIds: ['med'], obligationIds: ['dose'] }],
      warnings: feasible ? [{ ruleId: 'medication-window', message: 'Could not place a dose in every allowed medication window.',
        medicationIds: ['med'], obligationIds: ['dose'] }] : [],
      discrepancies: [], carryForward: [],
    } });
  }, () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  const conflicts = within(await screen.findByRole('region', { name: 'Timing conflicts' }));
  const results = within(screen.getByRole('region', { name: 'Schedule needs review' }));
  expect(conflicts.getByText((_, node) => node?.textContent === 'Example tablet · Dose 1')).toBeTruthy();
  expect(conflicts.queryByRole('button', { name: 'Show on timeline' })).toBeNull();
  expect(screen.queryByRole('region', { name: 'Schedule status' })).toBeNull();
  expect(results.queryByRole('button', { name: 'Retry schedule update' })).toBeNull();
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/schedule-apply'))).toBe(false);
  await user.click(conflicts.getByRole('button', { name: 'Review timing' }));
  expect(document.activeElement).toBe(await screen.findByRole('heading', { name: 'Day events' }));
  await user.click(screen.getByRole('tab', { name: 'Schedule' }));
  feasible = true;
  await user.click(screen.getByRole('button', { name: 'Generate schedule' }));
  // Someone else scheduled the day in the meantime, so the message and button say to plan again.
  await screen.findByText('This day changed. Plan again using the refreshed settings.');
  await screen.findByRole('region', { name: 'Schedule needs review' });
  expect(screen.queryByRole('button', { name: 'Generate schedule' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Plan again' }).classList.contains('primary')).toBe(true);
  expect(applies).toBe(1);
  await user.click(screen.getByRole('button', { name: 'Plan again' }));
  await user.click(screen.getByRole('button', { name: 'Plan again and save' }));
  await screen.findByText('Schedule ready');
  await screen.findByText('Best schedule found. The slots satisfy the rules.');
  await screen.findByText('Could not place a dose in every allowed medication window.');
  expect(applies).toBe(2);
});

it('shows specific timing conflicts below the timeline and highlights only affected scheduled doses', async () => {
  const reviewed = { ...medication, id: 'med-on-day', source: 'day' as const,
    rules: { ...medication.rules, minIntervalMinutes: 240 } };
  const next = [2, 3, 4].map((ordinal) => ({ ...dose, id: 'dose-' + ordinal, ordinal, medication: reviewed,
    currentPlannedAt: date + 'T20:00:00Z' }));
  const anchor = { ...dose, id: 'given', status: 'given' as const, medication: reviewed, currentPlannedAt: date + 'T16:00:00Z' };
  const unplannedMed = { ...medication, id: 'unplanned-med-on-day', medicationId: 'unplanned-med', source: 'day' as const,
    rules: { ...medication.rules, name: 'Unplanned tablet' } };
  const unplanned = { ...dose, id: 'unplanned', dayMedicationId: unplannedMed.id, medication: unplannedMed };
  const unrelated = { ...dose, id: 'other', currentPlannedAt: next[0]!.currentPlannedAt,
    medication: { ...medication, medicationId: 'other', rules: { ...medication.rules, name: 'Other tablet' } } };
  const day: DayPlan = { ...initialDay, scheduleStatus: 'needs-review', medications: [reviewed, unplannedMed], obligations: [anchor, ...next, unrelated, unplanned] };
  const { user, open } = setup((path) => path === '/api/medications' ? Response.json([]) : Response.json({ id: 'proposal', result: {
    status: 'infeasible', inputVersion: 1, assignments: [], unresolved: [...next.map(({ id }) => id), unrelated.id, unplanned.id],
    conflicts: [{ ruleId: 'minimum-interval', message: 'Minimum spacing does not fit.', medicationIds: ['med'], obligationIds: [anchor.id, ...next.map(({ id }) => id)] },
      { ruleId: 'fixed-time', message: 'Required time does not fit.', medicationIds: [unplannedMed.medicationId], obligationIds: [unplanned.id] },
      { ruleId: 'required-count', message: 'Review the daily dose count.', medicationIds: [], obligationIds: [] }],
  } }), () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'Recalculate all remaining doses' }));
  const card = await screen.findByRole('region', { name: 'Timing conflicts' });
  const timeline = screen.getByRole('region', { name: 'Daily timeline' });
  expect(timeline.nextElementSibling).toBe(card);
  const review = within(screen.getByRole('region', { name: 'Schedule needs review' }));
  expect(screen.getAllByRole('heading', { name: 'Schedule needs review' })).toHaveLength(1);
  expect(review.getByText('The schedule couldn’t be updated.')).toBeTruthy();
  expect(review.getByText('Previous scheduled times are still shown.')).toBeTruthy();
  expect(review.getByText('Review the daily dose count.')).toBeTruthy();
  expect(review.queryByText(/Example tablet|Other tablet|Change saved|Minimum spacing/)).toBeNull();
  expect(within(card).queryByText(/Other tablet|Minimum spacing|Required time/)).toBeNull();
  expect(within(card).getByText((_, node) => node?.textContent === 'Example tablet · Doses 2–4')).toBeTruthy();
  expect(within(card).getByText((_, node) => node?.textContent === 'Unplanned tablet · Dose 1')).toBeTruthy();
  await user.click(review.getByRole('link', { name: 'View timing conflicts' }));
  expect(document.activeElement).toBe(within(card).getByRole('heading', { name: 'Timing conflicts' }));
  await user.click(within(card).getByRole('button', { name: 'Show on timeline' }));
  const highlighted = timeline.querySelectorAll('[data-timing-conflict]');
  expect(highlighted).toHaveLength(3);
  expect(Array.from(highlighted, (row) => row.textContent)).toEqual([
    expect.stringContaining('Example tablet · Dose 2'), expect.stringContaining('Example tablet · Dose 3'), expect.stringContaining('Example tablet · Dose 4'),
  ]);
  expect(document.activeElement).toBe(highlighted[0]);
  await user.click(within(card).getAllByRole('button', { name: 'Review timing' })[0]!);
  expect(await screen.findByRole('tab', { name: 'Timing', selected: true })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit medication' }));
  expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Minimum interval (minutes)' }).value).toBe('240');
  await user.click(screen.getByRole('tab', { name: 'Basics' }));
  await user.click(review.getByRole('link', { name: 'View timing conflicts' }));
  expect(document.activeElement).toBe(within(card).getByRole('heading', { name: 'Timing conflicts' }));
  await user.click(within(card).getAllByRole('button', { name: 'Review timing' })[0]!);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit medication' }));
  expect(screen.getByRole('tab', { name: 'Timing', selected: true })).toBeTruthy();
  await user.click(review.getByRole('link', { name: 'View timing conflicts' }));
  await user.click(review.getByRole('button', { name: 'Recalculate all remaining doses' }));
  await screen.findByRole('region', { name: 'Timing conflicts' });
  expect(timeline.querySelectorAll('[data-timing-conflict]')).toHaveLength(0);
});

it('opens the affected dose time control from a timing conflict involving a pin', async () => {
  const planned = date + 'T20:00:00Z';
  const day: DayPlan = { ...initialDay, scheduleStatus: 'approved', obligations: [{ ...dose, currentPlannedAt: planned, pinnedAt: planned }] };
  const { user, open } = setup(() => Response.json({ id: 'proposal', result: {
    status: 'infeasible', inputVersion: 1, assignments: [], unresolved: ['dose'],
    conflicts: [{ ruleId: 'pinned-time', message: 'The pinned time conflicts.', obligationIds: ['dose'], medicationIds: ['med'] }],
  } }), () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  await user.click(screen.getByRole('button', { name: 'Plan again and save' }));
  await screen.findAllByText('The pinned time conflicts.');
  await user.click(screen.getByRole('button', { name: 'Close' }));
  const timing = within(await screen.findByRole('region', { name: 'Timing conflicts' }));
  await user.click(timing.getByRole('button', { name: 'Review timing' }));
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  expect(document.activeElement).toBe(timeline.getByRole('heading', { name: 'Example tablet · Dose 1' }));
  await user.click(timeline.getByRole('button', { name: 'Edit dose time' }));
  expect(await screen.findByRole('dialog', { name: 'Set dose time' })).toBeTruthy();
});

it('reports a search limit as inconclusive and retries the same schedule request', async () => {
  const { user, open, request } = setup(() => Response.json({ id: 'proposal', result: {
    status: 'search-limit', inputVersion: 1, assignments: [], unresolved: ['dose'],
    conflicts: [{ ruleId: 'search-budget', message: 'The search budget expired.', medicationIds: [], obligationIds: [] },
      { ruleId: 'minimum-interval', message: 'Minimum spacing does not fit.', medicationIds: ['med'], obligationIds: ['dose'] }],
  } }));
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  const review = within(await screen.findByRole('region', { name: 'Schedule needs review' }));
  expect(review.getByText('The search ended before finding a complete schedule or proving that none exists.')).toBeTruthy();
  expect(review.queryByText(/couldn’t be updated|search budget expired|Minimum spacing|Example tablet/)).toBeNull();
  await user.click(review.getByRole('button', { name: 'Retry schedule update' }));
  const previews = request.mock.calls.filter(([url]) => String(url).endsWith('/schedule-preview'));
  expect(previews).toHaveLength(2);
  expect(previews.map(([, options]) => JSON.parse(String(options?.body)).expectedVersion)).toEqual([1, 1]);
  expect(request.mock.calls.some(([url]) => String(url).endsWith('/schedule-apply'))).toBe(false);
  // The day has no schedule, so planning from a chosen time is only inside Try a change.
  expect(review.getByRole('button', { name: 'Try a change' })).toBeTruthy();
  expect(review.queryByRole('button', { name: /Plan again|Generate schedule/ })).toBeNull();
});

const previousDate = '2026-11-23';
it.each(['adjustment', 'full day'] as const)('recovers from a conflict when planning again with the %s schedule', async (scope) => {
  let feasible = false;
  let day: DayPlan = { ...initialDay, scheduleStatus: 'approved', scheduleFrom: date + 'T16:00:00.000Z' };
  const { open, user, request } = setup((path) => {
    if (path.endsWith('/schedule-apply')) {
      // The API saves no start when the whole day is planned.
      day = { ...day, version: 2, scheduleStatus: 'approved', scheduleFrom: scope === 'adjustment' ? date + 'T17:17:00.000Z' : null };
      return Response.json(day);
    }
    return Response.json({ id: 'proposal', result: {
      status: feasible ? 'optimal' : 'infeasible', inputVersion: 1, optimalityProven: feasible,
      assignments: [], unresolved: feasible ? [] : ['dose'],
      conflicts: feasible ? [] : [{ ruleId: 'meeting', message: 'Meeting blocks the required slot.', medicationIds: ['med'], obligationIds: ['dose'] }],
    } });
  }, () => day);
  await open();
  vi.setSystemTime(new Date(date + 'T17:00:38Z'));
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Plan again' }));
  const minute = dialog.getByLabelText<HTMLInputElement>('Plan again from minute');
  expect(minute.value).toBe('01');
  expect(dialog.getByText('End of day remains 7:00 PM.')).toBeTruthy();
  fireEvent.change(minute, { target: { value: '17' } });
  await user.click(dialog.getByRole('button', { name: 'Plan again and save' }));
  await dialog.findByText('Meeting blocks the required slot.');
  expect(minute.value).toBe('17');
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/schedule-apply'))).toBe(false);
  feasible = true;
  await user.click(dialog.getByRole('button', { name: 'Close' }));
  const review = within(screen.getByRole('region', { name: 'Schedule needs review' }));
  expect(review.queryByRole('button', { name: 'Generate schedule' })).toBeNull();
  await user.click(review.getByRole('button', { name: 'Plan again' }));
  expect(screen.getByLabelText<HTMLInputElement>('Plan again from minute').value).toBe('17');
  if (scope === 'full day') {
    fireEvent.change(screen.getByLabelText('Plan again from hour'), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('Plan again from minute'), { target: { value: '00' } });
  }
  await user.click(screen.getByRole('button', { name: 'Plan again and save' }));
  await screen.findByText('Schedule ready');
  expect(screen.queryByText('Schedule from 9:17 AM') !== null).toBe(scope === 'adjustment');
  expect(screen.queryByText(/Schedule from/) !== null).toBe(scope === 'adjustment');
  expect(screen.queryByRole('dialog')).toBeNull();
  const previews = request.mock.calls.filter(([path]) => String(path).endsWith('/schedule-preview'))
    .map(([, options]) => JSON.parse(String(options?.body)));
  expect(previews).toHaveLength(2);
  expect(previews[0]).toMatchObject({ scheduleFrom: date + 'T09:17:00-08:00' });
  expect(previews[1]).toMatchObject({ scheduleFrom: date + (scope === 'adjustment' ? 'T09:17:00-08:00' : 'T08:00:00-08:00') });
});

it.each([
  ['today, rounded up to the minute', '2026-11-24T20:15:30Z', '2026-11-24T20:16:00.000Z'],
  ['the last minute of today, exactly', '2026-11-25T07:59:30Z', '2026-11-25T07:59:30.000Z'],
  ['today before the window opens, over the whole window', '2026-11-24T15:59:00Z', undefined],
  ['today as the window opens', '2026-11-24T16:00:00Z', '2026-11-24T16:00:00.000Z'],
  ['a past date, over the whole window', '2026-11-25T20:00:00Z', undefined],
  ['a future date, over the whole window', '2026-11-23T20:00:00Z', undefined],
])('plans a day that was not generated for %s', async (_case, now, scheduleFrom) => {
  const { open, user, request } = setup(() => Response.json({ id: 'proposal', result: {
    status: 'search-limit', inputVersion: 1, optimalityProven: false, assignments: [], unresolved: ['dose'], conflicts: [],
  } }));
  await open();
  vi.setSystemTime(new Date(now));
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  await screen.findByRole('region', { name: 'Schedule needs review' });
  const [, options] = request.mock.calls.find(([path]) => String(path).endsWith('/schedule-preview'))!;
  const body = JSON.parse(String(options?.body)) as { scheduleFrom?: string };
  expect(body.scheduleFrom).toBe(scheduleFrom);
});

const recorded: AdministrationEvent = {
  id: 'event', obligationId: 'dose', kind: 'recorded', status: 'given', occurredAt: '2026-11-24T16:03:04.123Z',
  recordedAt: '2026-11-24T16:04:00.000Z', receivingDate: date, plannedAt: null, staffDisplayName: 'Example staff',
  reason: 'Original note', supersedesEventId: null, discrepancies: [],
};

function history(overrides: Partial<AdministrationHistory> = {}): AdministrationHistory {
  return { ownerDay: initialDay, obligation: dose, latestEventId: null, effectiveEventId: null, receivingDays: [], events: [], ...overrides };
}

function setupWindowSchedule(status: DayPlan['scheduleStatus'] = 'approved') {
  const originalTime = date + 'T16:00:00Z';
  const laterTime = date + 'T17:00:00Z';
  let day: DayPlan = { ...initialDay, scheduleStatus: status,
    obligations: [{ ...dose, currentPlannedAt: status === 'draft' ? null : originalTime }] };
  const previews: { version: number; respond: (response: Response) => void }[] = [];
  const writes = vi.fn();
  const applies = vi.fn();
  const patient = { id: 'patient', name: 'Example patient', username: 'example.patient', version: 1, medicationWindow: null, archivedAt: null };
  stubSignedInFetch(vi.fn<typeof fetch>(async (path, options) => {
    const body = options?.body ? JSON.parse(String(options.body)) : undefined;
    if (path === '/api/patients/patient/days/' + date && options?.method === 'PUT') {
      writes(body);
      expect(body.expectedVersion).toBe(day.version);
      day = { ...day, version: day.version + 1, medicationWindow: body.value,
        scheduleStatus: day.scheduleStatus === 'draft' ? 'draft' : 'needs-review' };
      return Response.json({ ...day, scheduleTimingChanged: true });
    }
    if (path === '/api/patients/patient/days/' + date) return Response.json(day);
    if (path === '/api/patients/other/days/' + date) {
      return Response.json({ ...initialDay, id: 'other-day', patientId: 'other', medicationWindow: { start: '07:00', end: '19:00' } });
    }
    if (String(path).endsWith('/schedule-preview')) {
      expect(body.remainingOnly).toBe(true);
      return new Promise((respond) => previews.push({ version: body.expectedVersion, respond }));
    }
    if (String(path).endsWith('/schedule-apply')) {
      applies(body);
      expect(body.expectedVersion).toBe(day.version);
      day = { ...day, version: day.version + 1, scheduleStatus: 'approved',
        obligations: [{ ...dose, currentPlannedAt: body.proposalId === 'unchanged' ? date + 'T17:00:00.000Z' : laterTime }] };
      return Response.json(day);
    }
    return Response.json(null, { status: 404 });
  }));
  const workspace = (id = 'patient') => <MemoryRouter>
    <DayWorkspace key={id} patient={{ ...patient, id }} date={date} active="Settings" canCreate onPatientChanged={vi.fn()} />
  </MemoryRouter>;
  const view = render(workspace());
  const user = userEvent.setup();
  async function edit(hour: string) {
    await user.click(await screen.findByRole('button', { name: 'Edit daily window' }));
    fireEvent.change(screen.getByLabelText('Medication window start hour'), { target: { value: hour } });
    await user.click(screen.getByRole('button', { name: 'Save window' }));
    expect(screen.queryByRole('button', { name: 'Save window' })).toBeNull();
  }
  async function complete(index: number, id = 'moved') {
    await act(async () => {
      const { version, respond } = previews[index]!;
      respond(Response.json({ id, result: { status: 'optimal', inputVersion: version, assignments: [], unresolved: [], conflicts: [] } }));
    });
  }
  return { edit, complete, previews, writes, applies, user, navigate: () => view.rerender(workspace('other')) };
}

it('recalculates a saved window and only announces doses whose slots changed', async () => {
  const { edit, complete, previews } = setupWindowSchedule();
  await edit('9');
  expect(previews.map(({ version }) => version)).toEqual([2]);
  await complete(0);
  const toast = await screen.findByText('Schedule updated · 1 dose moved');
  expect(toast.closest('[role="status"]')).toBeTruthy();
  await edit('10');
  await complete(1, 'unchanged');
  expect(screen.queryByText(/Schedule updated/)).toBeNull();
});

it('keeps a draft day manual after a window edit', async () => {
  const { edit, previews, writes } = setupWindowSchedule('draft');
  await edit('9');
  expect(writes).toHaveBeenCalledOnce();
  expect(previews).toHaveLength(0);
});

it('keeps an infeasible edit saved and recalculates remaining doses without resaving the edit', async () => {
  const { edit, complete, previews, writes, user } = setupWindowSchedule();
  await edit('9');
  expect(previews).toHaveLength(1);
  await act(async () => previews[0]!.respond(Response.json({ id: 'conflict', result: {
    status: 'infeasible', inputVersion: 2, assignments: [], unresolved: ['dose'],
    conflicts: [{ ruleId: 'pinned-time', obligationIds: [], medicationIds: [], message: 'The pinned time conflicts.' }],
  } })));
  const review = within(await screen.findByRole('region', { name: 'Schedule needs review' }));
  expect(review.getByText('Change saved.')).toBeTruthy();
  expect(review.getByText('The pinned time conflicts.')).toBeTruthy();
  expect(review.getByRole('button', { name: 'Review daily timeline' })).toBeTruthy();
  expect(review.getByText('Use Set dose time or Edit dose time on the daily timeline.')).toBeTruthy();
  await user.click(review.getByRole('button', { name: 'Recalculate all remaining doses' }));
  expect(previews.map(({ version }) => version)).toEqual([2, 2]);
  await complete(1);
  await screen.findByText('Schedule updated · 1 dose moved');
  expect(screen.queryByRole('region', { name: 'Schedule needs review' })).toBeNull();
  expect(writes).toHaveBeenCalledOnce();
});

it('uses the latest saved edit when previews overlap and ignores the previous patient after navigation', async () => {
  const { edit, complete, previews, applies, navigate } = setupWindowSchedule();
  await edit('9');
  await edit('10');
  expect(previews.map(({ version }) => version)).toEqual([2, 3]);
  await complete(0);
  expect(applies).not.toHaveBeenCalled();
  expect(screen.queryByText(/Schedule updated/)).toBeNull();
  await complete(1);
  await screen.findByText('Schedule updated · 1 dose moved');
  expect(applies).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedVersion: 3 }));
  await edit('11');
  expect(previews.map(({ version }) => version)).toEqual([2, 3, 5]);
  navigate();
  await screen.findByText('7:00 AM – 7:00 PM · America/Los_Angeles');
  await complete(2);
  expect(applies).toHaveBeenCalledOnce();
  expect(screen.queryByText(/Schedule updated|Change saved/)).toBeNull();
});

it.each(['record', 'correct'])('automatically replans after a same-day Given %s', async (mode) => {
  const correcting = mode === 'correct';
  const eventPath = '/api/doses/dose/events';
  const result = { status: 'optimal', inputVersion: 2, unresolved: [], assignments: [], conflicts: [] };
  const previous = { ...recorded, status: 'missed' as const, occurredAt: null, receivingDate: null };
  const first = { ...dose, status: correcting ? 'missed' as const : 'pending' as const,
    currentPlannedAt: date + 'T16:00:00Z' };
  const given = { ...first, status: 'given' as const };
  const pending = { ...dose, id: 'next', ordinal: 2, currentPlannedAt: date + 'T20:00:00Z' };
  let day: DayPlan = { ...initialDay, scheduleStatus: 'approved', obligations: [first, pending] };
  const actualTime = correcting ? '12:00' : '11:30';
  const { user, request, open } = setup((path, options) => {
    if (options?.method !== 'POST') return Response.json(history(correcting ? {
      ownerDay: day, obligation: first, latestEventId: previous.id, effectiveEventId: previous.id, events: [previous],
    } : { ownerDay: day, obligation: first }));
    if (path === eventPath || path === '/api/events/event/corrections') {
      day = { ...day, version: 2, scheduleStatus: 'needs-review', obligations: [given, pending],
        givenAtByObligation: { [given.id]: date + 'T' + actualTime + ':00-08:00' } };
      return Response.json({ event: recorded, obligation: given, ownerDayVersion: 2, scheduleStatusBeforeRecord: 'approved' });
    }
    if (path.endsWith('/schedule-preview')) return Response.json({ id: 'proposal', result });
    if (path.endsWith('/schedule-apply')) {
      day = { ...day, version: 3, scheduleStatus: 'approved',
        obligations: [given, { ...pending, currentPlannedAt: date + (correcting ? 'T22:00:00Z' : 'T21:30:00Z') }] };
      return Response.json(day);
    }
    return Response.json(null, { status: 404 });
  }, () => day);
  await open();
  const firstRow = within(await screen.findByRole('listitem', { name: 'Example tablet · Dose 1' }));
  await user.click(firstRow.getByRole('button', { name: correcting ? 'Correct' : 'Given' }));
  const dialog = within(await screen.findByRole('dialog'));
  const summary = await dialog.findByText(correcting ? /Dose 1 · Missed/ : /Dose 1 · Pending/);
  expect(summary.textContent).toContain('Example tablet · Test form');
  expect(dialog.getByText('Example patient')).toBeTruthy();
  expect(dialog.getByText('Planned 8:00 AM')).toBeTruthy();
  expect(dialog.getByText('2026-11-24 · America/Los_Angeles')).toBeTruthy();
  if (correcting) await user.selectOptions(await dialog.findByLabelText('Outcome'), 'given');
  fireEvent.change(await dialog.findByLabelText('Given at hour'), { target: { value: actualTime.slice(0, 2) } });
  fireEvent.change(dialog.getByLabelText('Given at minute'), { target: { value: actualTime.slice(3) } });
  fireEvent.change(dialog.getByLabelText('Given at AM/PM'), { target: { value: correcting ? 'PM' : 'AM' } });
  await user.click(dialog.getByRole('button', { name: correcting ? 'Save correction' : 'Save outcome' }));
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  await timeline.findByText((_, element) => element?.textContent === (correcting ? '2:00 PM' : '1:30 PM'),
    { selector: '.timeline-slot-heading' });
  await screen.findByText('Schedule updated · 1 dose moved');
  const badgeTime = correcting ? '12:00 PM' : '11:30 AM';
  expect(timeline.getByText(badgeTime).closest('.status-tag')?.textContent).toBe('Given at ' + badgeTime);
  expect(firstRow.getByText(badgeTime).closest('.status-tag')?.textContent).toBe('Given at ' + badgeTime);
  expect(firstRow.getByText('Planned 8:00 AM')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  const writes = request.mock.calls.filter(([, options]) => options?.method === 'POST')
    .map(([path, options]) => ({ path, body: JSON.parse(String(options?.body)) }));
  expect(writes).toMatchObject([
    { path: correcting ? '/api/events/event/corrections' : eventPath,
      body: { occurredAt: date + 'T' + actualTime + ':00-08:00', expectedVersion: 1 } },
    { path: '/api/days/day/schedule-preview', body: { expectedVersion: 2, administrationEventId: 'event' } },
    { path: '/api/days/day/schedule-apply', body: { expectedVersion: 2, proposalId: 'proposal' } },
  ]);
  expect(writes[1]?.body).not.toHaveProperty('scheduleFrom');
});

it('shows the clinic date of a cross-day actual and keeps a legacy Given badge', async () => {
  const day: DayPlan = { ...initialDay, scheduleStatus: 'approved', obligations: [
    { ...dose, status: 'given', currentPlannedAt: date + 'T16:00:00Z' },
    { ...dose, id: 'legacy', ordinal: 2, status: 'given', currentPlannedAt: date + 'T20:00:00Z' },
  ], givenAtByObligation: { [dose.id]: '2026-11-25T08:00:00Z' } };
  const { open } = setup(() => Response.json(null, { status: 404 }), () => day);
  await open();
  const view = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  expect(view.getByText('2026-11-25 12:00 AM -08:00').closest('.status-tag')?.textContent)
    .toBe('Given at 2026-11-25 12:00 AM -08:00');
  expect(view.getByText('Given', { exact: true })).toBeTruthy();
  expect(screen.queryByText('Last given')).toBeNull();
});

it.each(['infeasible', 'stale', 'error', 'unconfirmed', 'intervening edit'])('keeps a saved Given after an automatic schedule %s', async (failure) => {
  const next = { ...dose, id: 'next', ordinal: 2, currentPlannedAt: date + 'T20:00:00Z' };
  let day: DayPlan = { ...initialDay, scheduleStatus: 'approved', obligations: [dose, next] };
  const path = '/api/doses/dose/events';
  const { open, user, request } = setup((url, options) => {
    if (url === path && options?.method !== 'POST') return Response.json(history());
    if (url === path) {
      const given = { ...dose, status: 'given' as const };
      day = { ...day, version: 2, scheduleStatus: 'needs-review', obligations: [given, next] };
      return Response.json({ event: recorded, obligation: given, ownerDayVersion: 2, scheduleStatusBeforeRecord: 'approved' });
    }
    if (url.endsWith('/schedule-apply')) {
      if (failure === 'unconfirmed') throw new TypeError('Connection lost during apply.');
      return Response.json({ message: 'Day changed.' }, { status: 409 });
    }
    if (failure === 'error') throw new TypeError('Error reaching API.');
    return Response.json({ id: 'proposal', result: {
      status: failure === 'infeasible' ? 'infeasible' : 'optimal', inputVersion: 2, assignments: [],
      unresolved: failure === 'infeasible' ? [next.id] : [],
      conflicts: failure === 'infeasible'
        ? [{ ruleId: 'minimum-interval', message: 'Minimum spacing does not fit.', medicationIds: [], obligationIds: [next.id] }] : [],
    } });
  }, () => day);
  await open();
  const list = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  const first = within(list.getByRole('listitem', { name: 'Example tablet · Dose 1' }));
  await user.click(first.getByRole('button', { name: 'Given' }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.click(await dialog.findByRole('button', { name: 'Save outcome' }));
  const review = within(await screen.findByRole('region', { name: 'Schedule needs review' }));
  expect(review.getByText('Dose record saved.')).toBeTruthy();
  expect(review.getByText('Previous scheduled times are still shown.')).toBeTruthy();
  if (failure === 'infeasible') {
    const timing = within(await screen.findByRole('region', { name: 'Timing conflicts' }));
    expect(timing.getByText((_, node) => node?.textContent === 'Example tablet · Dose 2')).toBeTruthy();
    expect(review.queryByText('Minimum spacing does not fit.')).toBeNull();
    expect(review.queryByRole('button', { name: 'Retry schedule update' })).toBeNull();
  } else {
    expect(review.getByRole('button', { name: 'Retry schedule update' })).toBeTruthy();
  }
  if (failure === 'intervening edit') {
    day = { ...day, version: 3 };
    await user.click(review.getByRole('button', { name: 'Retry schedule update' }));
    await screen.findByRole('button', { name: 'Recalculate all remaining doses' });
    expect(request.mock.calls.filter(([url]) => String(url).endsWith('/schedule-preview'))).toHaveLength(1);
  }
  if (failure === 'error') {
    expect(review.getByRole('button', { name: 'Try a change' })).toBeTruthy();
    expect(review.getByRole('button', { name: 'Plan again' })).toBeTruthy();
    expect(review.queryByRole('button', { name: 'Generate schedule' })).toBeNull();
    await user.click(review.getByRole('button', { name: 'Retry schedule update' }));
    await screen.findByRole('button', { name: 'Retry schedule update' });
    const previews = request.mock.calls.filter(([url]) => String(url).endsWith('/schedule-preview'));
    expect(previews.map(([, options]) => JSON.parse(String(options?.body)))).toMatchObject([
      { expectedVersion: 2, administrationEventId: 'event' },
      { expectedVersion: 2, administrationEventId: 'event' },
    ]);
  }
  expect(screen.queryByRole('dialog')).toBeNull();
  await first.findByText('Given', { exact: true });
  expect(list.getByText('Planned 12:00 PM')).toBeTruthy();
  expect(request.mock.calls.filter(([url, options]) => url === path && options?.method === 'POST')).toHaveLength(1);
  expect(request.mock.calls.filter(([url]) => String(url).endsWith('/schedule-apply'))).toHaveLength(
    failure === 'stale' || failure === 'unconfirmed' || failure === 'intervening edit' ? 1 : 0,
  );
});

it('retains a correction draft on conflict and requires an explicit retry', async () => {
  let current = history({ obligation: { ...dose, status: 'given' }, latestEventId: 'event', effectiveEventId: 'event', events: [recorded] });
  let day = { ...initialDay, obligations: [current.obligation] };
  const writes: { path: string; body: unknown }[] = [];
  const { user, open } = setup((path, options) => {
    if (path === '/api/doses/dose/events') return Response.json(current);
    if (path === '/api/days/day/schedule-preview') return Response.json({ message: 'Day changed.' }, { status: 409 });
    writes.push({ path, body: JSON.parse(String(options?.body)) });
    if (writes.length === 1) {
      const latest = { ...recorded, id: 'other-event', kind: 'correction' as const, supersedesEventId: 'event', reason: 'Other staff edit' };
      day = { ...day, version: 2 };
      current = { ...current, ownerDay: day, latestEventId: latest.id, effectiveEventId: latest.id, events: [recorded, latest] };
      return Response.json({ message: 'Another staff member corrected this event.', code: 'event-superseded' }, { status: 409 });
    }
    return Response.json({ event: recorded, obligation: current.obligation, ownerDayVersion: day.version + 1 });
  }, () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'Correct' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Correct outcome' }));
  const hour = await dialog.findByLabelText<HTMLInputElement>('Given at hour');
  expect(hour.value).toBe('8');
  expect(dialog.getByLabelText<HTMLInputElement>('Given at minute').value).toBe('03');
  await user.type(dialog.getByLabelText('Notes (optional)'), 'My draft remains');
  await user.click(dialog.getByRole('button', { name: 'Save correction' }));
  await dialog.findByText('This dose record changed. Your draft is still here. Check the latest entry before saving again.');
  await user.click(dialog.getByText('Administration history', { selector: 'summary' }));
  await dialog.findByText('Other staff edit');
  expect(dialog.getByLabelText<HTMLTextAreaElement>('Notes (optional)').value).toBe('My draft remains');
  expect(writes).toHaveLength(1);
  await user.click(dialog.getByRole('button', { name: 'Save correction' }));
  expect(writes[1]).toMatchObject({ path: '/api/events/other-event/corrections', body: {
    status: 'given', occurredAt: '2026-11-24T08:03:04.123-08:00', expectedVersion: 2,
    reason: 'My draft remains',
  } });
});

it('records a time on the selected clinic date and keeps other days off the timeline', async () => {
  const carried = { ...dose, id: 'carried', currentPlannedAt: '2026-11-24T18:00:00Z', status: 'delayed' as const };
  const day = { ...initialDay, receivedAdministrations: [
    { obligationId: 'received', ownerDayId: 'old-day', eventId: 'event', medication, occurredAt: recorded.occurredAt! },
  ], scheduledCarryovers: [{ ownerDayId: 'old-day', obligation: carried }] };
  const { user, open, request } = setup((path, options) => {
    if (path === '/api/doses/dose/events') {
      return options?.method === 'POST' ? Response.json({ event: { ...recorded, occurredAt: date + 'T23:30:00-08:00' },
        obligation: { ...dose, status: 'given' }, ownerDayVersion: day.version + 1, scheduleStatusBeforeRecord: 'draft' })
        : Response.json(history());
    }
    if (path.endsWith('/schedule-preview')) return Response.json({ id: 'proposal', result: {
      status: 'optimal', inputVersion: 2, assignments: [], unresolved: [],
    } });
    if (path.endsWith('/schedule-apply')) return Response.json(day);
    return Response.json(null, { status: 404 });
  }, () => day);
  await open();
  vi.setSystemTime(new Date('2026-11-27T04:30:00Z'));
  const list = within(await screen.findByRole('region', { name: 'Daily timeline' }));
  expect(list.getAllByRole('listitem', { name: /Dose/ })).toHaveLength(1);
  await user.click(list.getByRole('button', { name: 'Given' }));
  const dialog = within(await screen.findByRole('dialog'));
  const hour = await dialog.findByLabelText<HTMLInputElement>('Given at hour');
  expect(hour.value).toBe('');
  expect(dialog.getByLabelText<HTMLInputElement>('Given at minute').value).toBe('');
  expect(dialog.getByLabelText<HTMLSelectElement>('Given at AM/PM').value).toBe('');
  fireEvent.change(hour, { target: { value: '11' } });
  fireEvent.change(dialog.getByLabelText('Given at minute'), { target: { value: '30' } });
  await user.selectOptions(dialog.getByLabelText('Given at AM/PM'), 'PM');
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  expect(request.mock.calls.some(([url]) => String(url).endsWith('/schedule-preview'))).toBe(false);
  const writes = request.mock.calls.filter(([path, options]) => path === '/api/doses/dose/events' && options?.method === 'POST');
  expect(writes).toHaveLength(1);
  expect(JSON.parse(String(writes[0]?.[1]?.body))).toMatchObject({
    occurredAt: date + 'T23:30:00-08:00', expectedVersion: 1, expectedReceivingDays: [],
    reason: null,
  });
});

it('retains a legacy cross-date actual when correcting its notes', async () => {
  const legacy = { ...recorded, receivingDate: previousDate, occurredAt: date + 'T07:45:37.123Z' };
  const given = { ...dose, status: 'given' as const };
  const day = { ...initialDay, obligations: [given] };
  const { user, open, request } = setup((path, options) => {
    if (path === '/api/doses/dose/events') return Response.json(history({
      ownerDay: day, obligation: given, latestEventId: legacy.id, effectiveEventId: legacy.id, events: [legacy],
      receivingDays: [{ date: previousDate, version: 3 }],
    }));
    if (path.endsWith('/corrections') && options?.method === 'POST') {
      return Response.json({ event: legacy, obligation: given, ownerDayVersion: day.version + 1 });
    }
    return Response.json(null, { status: 404 });
  }, () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'Correct' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Correct outcome' }));
  const hour = await dialog.findByLabelText<HTMLInputElement>('Given at hour');
  expect(hour.value).toBe('11');
  expect(dialog.getByLabelText<HTMLInputElement>('Given at minute').value).toBe('45');
  expect(dialog.getByLabelText<HTMLSelectElement>('Given at AM/PM').value).toBe('PM');
  expect(dialog.getByLabelText<HTMLInputElement>('Given date').value).toBe(previousDate);
  await user.type(dialog.getByLabelText('Notes (optional)'), 'Corrected notes');
  await user.click(dialog.getByRole('button', { name: 'Save correction' }));
  await dialog.findByText('Dose saved. Automatic replanning applies only to doses given on their scheduled clinic day.');
  const correction = request.mock.calls.find(([path]) => String(path).endsWith('/corrections'));
  expect(JSON.parse(String(correction?.[1]?.body))).toMatchObject({
    occurredAt: previousDate + 'T23:45:37.123-08:00', expectedReceivingDays: [{ date: previousDate, version: 3 }],
    reason: 'Corrected notes',
  });
  expect(request.mock.calls.some(([path]) => String(path).endsWith('/schedule-preview'))).toBe(false);
});

it.each([
  ['2026-03-08', null],
  ['2026-11-01', '-08:00'],
])('validates a Given time against the selected date in the clinic timezone on %s', async (localDate, offset) => {
  const day = { ...initialDay, date: localDate };
  const writes: string[] = [];
  const { user, open } = setup((_path, options) => {
    if (options?.method !== 'POST') return Response.json(history({ ownerDay: day }));
    writes.push(JSON.parse(String(options.body)).occurredAt);
    return Response.json({ message: 'Stop after checking the timestamp.' }, { status: 400 });
  }, () => day);
  await open();
  if (offset) vi.setSystemTime(new Date('2026-11-03T09:30:00.123Z'));
  await user.click(await screen.findByRole('button', { name: 'Given' }));
  const dialog = within(await screen.findByRole('dialog'));
  const hour = await dialog.findByLabelText('Given at hour');
  if (offset) {
    // The dose belongs to an earlier clinic day, so staff enter the time.
    fireEvent.change(hour, { target: { value: '1' } });
    fireEvent.change(dialog.getByLabelText('Given at minute'), { target: { value: '30' } });
    await user.selectOptions(dialog.getByLabelText('Given at AM/PM'), 'AM');
    expect(dialog.getByLabelText<HTMLSelectElement>('UTC offset for repeated time').value).toBe('');
  } else {
    fireEvent.change(hour, { target: { value: '2' } });
    fireEvent.change(dialog.getByLabelText('Given at minute'), { target: { value: '30' } });
    expect(dialog.getByText('This local time does not exist in America/Los_Angeles. Enter another time.')).toBeTruthy();
  }
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  expect(writes).toHaveLength(0);
  if (!offset) return;
  await user.selectOptions(dialog.getByLabelText('UTC offset for repeated time'), offset);
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  expect(writes).toEqual([localDate + 'T01:30:00' + offset]);
});

it('requires acknowledgement for retrospective outcomes and for reconciliation of a pinned dose', async () => {
  const cancelled = { ...dose, status: 'cancelled' as const, cancellationReason: 'Removed from plan.' };
  const day = { ...initialDay, obligations: [cancelled] };
  const writes: object[] = [];
  const { user, open } = setup((_path, options) => {
    if (options?.method !== 'POST') return Response.json(history({ obligation: cancelled }));
    writes.push(JSON.parse(String(options.body)));
    return writes.length === 1
      ? Response.json({ code: 'pinned-cancellation', message: 'One other pinned dose would be cancelled.' }, { status: 409 })
      : Response.json({ obligation: { ...cancelled, status: 'missed' } });
  }, () => day);
  await open();
  await user.click(await screen.findByRole('button', { name: 'View record' }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.click(await dialog.findByRole('button', { name: 'Record outcome' }));
  await user.selectOptions(dialog.getByLabelText('Outcome'), 'missed');
  await user.type(dialog.getByLabelText('Notes (optional)'), 'Retrospective note');
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  expect(writes).toHaveLength(0);
  await user.click(dialog.getByRole('checkbox', { name: 'Acknowledge that this dose was cancelled' }));
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  const confirm = await dialog.findByRole('checkbox', { name: 'Confirm cancellation of another pinned dose' });
  expect(dialog.getByLabelText<HTMLTextAreaElement>('Notes (optional)').value).toBe('Retrospective note');
  await user.click(confirm);
  await user.click(dialog.getByRole('button', { name: 'Save outcome' }));
  expect(writes[1]).toMatchObject({ acknowledgeCancellation: true, confirmPinnedCancellation: true, reason: 'Retrospective note' });
});

it('shows the pin validation message without its internal field name', async () => {
  const message = 'This time overlaps Breakfast. Choose a time outside the event.';
  const { user, open } = setup(() => Response.json({ errors: [{ field: 'pinnedAt', message }] }, { status: 400 }));
  await open();
  await user.click(await screen.findByRole('button', { name: 'Set dose time' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Set dose time' }));
  fireEvent.change(dialog.getByLabelText('Planned time hour'), { target: { value: '9' } });
  fireEvent.change(dialog.getByLabelText('Planned time minute'), { target: { value: '00' } });
  fireEvent.change(dialog.getByLabelText('Planned time AM/PM'), { target: { value: 'AM' } });
  await user.click(dialog.getByRole('button', { name: 'Save time' }));
  expect((await dialog.findByRole('alert')).textContent).toBe(message);
});

it('sets a dose time using the chosen offset and restores automatic scheduling', async () => {
  let day = { ...initialDay, date: '2026-11-01' };
  const writes: object[] = [];
  const { user, open } = setup((_path, options) => {
    const body = JSON.parse(String(options?.body));
    writes.push(body);
    day = { ...day, version: day.version + 1,
      obligations: [{ ...dose, pinnedAt: body.pinnedAt === null ? null : '2026-11-01T09:30:00.000Z' }] };
    return Response.json(day);
  }, () => day);
  await open();
  const pin = await screen.findByRole('button', { name: 'Set dose time' });
  expect(screen.getByTitle('Set dose time')).toBe(pin);
  await user.click(pin);
  const dialog = within(await screen.findByRole('dialog', { name: 'Set dose time' }));
  fireEvent.change(dialog.getByLabelText('Planned time hour'), { target: { value: '1' } });
  fireEvent.change(dialog.getByLabelText('Planned time minute'), { target: { value: '30' } });
  fireEvent.change(dialog.getByLabelText('Planned time AM/PM'), { target: { value: 'AM' } });
  const offset = dialog.getByLabelText('UTC offset for repeated time');
  await user.click(dialog.getByRole('button', { name: 'Save time' }));
  expect(writes).toHaveLength(0);
  await user.selectOptions(offset, '-08:00');
  await user.click(dialog.getByRole('button', { name: 'Save time' }));
  await screen.findByText('Time set for 2026-11-01 1:30 AM -08:00');
  const editPin = screen.getByRole('button', { name: 'Edit dose time' });
  expect(screen.getByTitle('Edit dose time')).toBe(editPin);
  expect(document.activeElement).toBe(editPin);
  await user.click(editPin);
  await user.click(await screen.findByRole('button', { name: 'Use automatic scheduling' }));
  expect(writes).toMatchObject([
    { expectedVersion: 1, pinnedAt: '2026-11-01T01:30:00-08:00' },
    { expectedVersion: 2, pinnedAt: null },
  ]);
});

it('aborts the history request when a dialog is closed', async () => {
  let signal: AbortSignal | null | undefined;
  const { user, open } = setup((_path, options) => {
    signal = options?.signal;
    return new Promise(() => {});
  });
  await open();
  await user.click(await screen.findByRole('button', { name: 'View record' }));
  await screen.findByText('Loading dose record…');
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(signal?.aborted).toBe(true);
});

it('moves Now past simultaneous due doses, catches up on resume and clears at clinic midnight', () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T16:00:20Z'));
  const due = { ...dose, currentPlannedAt: '2026-11-24T16:00:20Z' };
  const day = { ...initialDay, obligations: [due, { ...due, id: 'second' }, { ...dose, id: 'unscheduled' }] };
  const view = render(<Timeline day={day} archived={false} busy={false} open={vi.fn()} />);
  expect(screen.getByText('Now · 8:00 AM')).toBeTruthy();
  expect(screen.getByText('Without a planned slot')).toBeTruthy();
  expect(screen.getByRole('img', { name: /2 timed doses.*1 without a planned slot/ })).toBeTruthy();
  const spread = view.container.querySelector('.day-spread');
  expect(spread?.querySelectorAll('.spread-column')).toHaveLength(1);
  expect(spread?.querySelectorAll('[data-node="pending"]')).toHaveLength(2);
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  const summary = within(screen.getByRole('complementary', { name: 'Day summary' }));
  expect(summary.getByText('Not generated')).toBeTruthy();
  expect(summary.getByText('8:00 AM', { selector: '.next-time' })).toBeTruthy();
  expect(summary.getByText('+1 more at 8:00 AM')).toBeTruthy();
  const given = timeline.getAllByRole('button', { name: 'Given' })[0]!;
  given.focus();
  expect(given.classList.contains('primary')).toBe(false);
  expect(timeline.queryByText(/past planned time/)).toBeNull();
  act(() => { vi.advanceTimersByTime(1); });
  expect(document.activeElement).toBe(given);
  expect(given.classList.contains('primary')).toBe(true);
  expect(summary.getByText('No upcoming planned doses')).toBeTruthy();
  expect(summary.queryByText(/more at/)).toBeNull();
  expect(summary.getByText(/2 past planned time/)).toBeTruthy();
  expect(timeline.getAllByText(/past planned time/)).toHaveLength(2);
  act(() => { vi.advanceTimersByTime(120000); });
  expect(screen.getAllByText('2 min past planned time')).toHaveLength(2);
  vi.setSystemTime(new Date('2026-11-25T07:59:59Z'));
  fireEvent(document, new Event('visibilitychange'));
  expect(screen.getByText('Now · 11:59 PM')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(1000); });
  expect(screen.queryByText(/^Now ·/)).toBeNull();
  expect(timeline.queryByText(/past planned time/)).toBeNull();
  expect(screen.getAllByText('Not recorded yet', { selector: '.rail-late' })).toHaveLength(2);
  expect(timeline.queryByText('Missed', { selector: '.status-tag' })).toBeNull();
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('includes cross-date administrations once in progress and last given without adding actions', () => {
  vi.setSystemTime(new Date(date + 'T18:00:00Z'));
  const carried = { ...dose, id: 'prior', status: 'given' as const };
  const day: DayPlan = {
    ...initialDay, scheduleStatus: 'approved',
    obligations: [{ ...dose, status: 'given' }, { ...dose, id: 'future', ordinal: 2, currentPlannedAt: date + 'T20:00:00Z' }],
    givenAtByObligation: { dose: date + 'T16:30:00Z' },
    scheduledCarryovers: [{ ownerDayId: 'yesterday', obligation: carried }],
    receivedAdministrations: [{
      ownerDayId: 'yesterday', obligationId: carried.id, eventId: 'event', occurredAt: date + 'T17:00:00Z',
      medication: { ...medication, rules: { ...medication.rules, name: 'Overnight tablet' } },
    }],
  };
  const view = render(<Timeline day={day} archived={false} busy={false} open={vi.fn()} />);
  const summary = within(screen.getByRole('complementary', { name: 'Day summary' }));
  expect(summary.getByText('2 of 3 given')).toBeTruthy();
  expect(summary.getByText('Overnight tablet · 9:00 AM')).toBeTruthy();
  expect(summary.getByText('Ready')).toBeTruthy();
  expect(summary.queryByText(/more at/)).toBeNull();
  expect(screen.getAllByRole('button', { name: 'View record' })).toHaveLength(2);
  expect(screen.getAllByRole('button', { name: 'Given' })).toHaveLength(1);
  view.rerender(<Timeline day={{ ...day, scheduleStatus: 'needs-review', scheduledCarryovers: [], givenAtByObligation: { dose: date + 'T17:30:00Z' } }}
    archived={false} busy={false} open={vi.fn()} />);
  expect(summary.getByText('2 of 3 given')).toBeTruthy();
  expect(summary.getByText('Example tablet · 9:30 AM')).toBeTruthy();
  expect(summary.getByText('Needs review')).toBeTruthy();
});

it.each([
  ['2026-03-08', '02:30', 0],
  ['2026-11-01', '01:30', 2],
] as const)('plots only real event instants on %s and never adds Now to another day', (date, startTime, count) => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-24T16:00:00Z'));
  const day: DayPlan = { ...initialDay, date, meetings: [{
    id: 'visit', meetingId: 'event', source: 'day', rules: { name: 'Visit', startTime, durationMinutes: 20 },
  }] };
  const { container } = render(<Timeline day={day} archived={false} busy={false} open={vi.fn()} />);
  expect(screen.queryByText(/^Now ·/)).toBeNull();
  expect(container.querySelectorAll('.spread-band')).toHaveLength(count);
  if (count) {
    expect(screen.getByRole('img', { name: /2 events/ })).toBeTruthy();
    expect(screen.getByText(/UTC offset -07:00/)).toBeTruthy();
    expect(screen.getByText(/UTC offset -08:00/)).toBeTruthy();
  } else expect(screen.getByText(/Nonexistent local start/)).toBeTruthy();
});

it('keeps delayed, cancelled and archived entries explicit and restricts edits while busy', () => {
  vi.setSystemTime(new Date(date + 'T17:00:00Z'));
  const day: DayPlan = { ...initialDay, obligations: [
    { ...dose, status: 'delayed', currentPlannedAt: date + 'T16:30:00Z' },
    { ...dose, id: 'cancel', ordinal: 2, status: 'cancelled', cancellationReason: 'Plan changed' },
    { ...dose, id: 'given', ordinal: 3, status: 'given' },
  ], givenAtByObligation: { given: date + 'T16:05:00Z' } };
  const view = render(<Timeline day={day} archived={false} busy open={vi.fn()} />);
  const timeline = within(screen.getByRole('region', { name: 'Daily timeline' }));
  expect(timeline.getByText('Delayed')).toBeTruthy();
  expect(timeline.getByText('30 min past planned time')).toBeTruthy();
  expect(timeline.getByText('Plan changed')).toBeTruthy();
  expect(timeline.getByRole<HTMLButtonElement>('button', { name: 'Given' }).disabled).toBe(true);
  expect(screen.getByText('1 of 2 given')).toBeTruthy();
  expect(screen.getByText('Example tablet · 8:05 AM')).toBeTruthy();
  view.rerender(<Timeline day={day} archived busy={false} open={vi.fn()} />);
  expect(timeline.getAllByRole('button')).toEqual(timeline.getAllByRole('button', { name: 'View record' }));
  expect(timeline.getAllByRole('button')).toHaveLength(3);
});

it('keeps the issue and review destination when a pinned dose cannot be identified', async () => {
  const { user, open } = setup(() => Response.json({ id: 'proposal', result: {
    status: 'infeasible', inputVersion: 1, assignments: [], unresolved: [],
    conflicts: [{ ruleId: 'pinned-time', message: 'The pinned time conflicts.', obligationIds: [], medicationIds: [] }],
  } }));
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  await user.click(await screen.findByRole('button', { name: 'Review daily timeline' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Daily timeline' }));
});

it('shows pinned-time issues in preview, adjustment and rounds without schedule-only review actions', () => {
  render(<ScheduleProblems day={initialDay} result={{
    status: 'infeasible', inputVersion: 1, optimalityProven: false, assignments: [], unresolved: [],
    conflicts: [{ ruleId: 'pinned-time', message: 'The pinned time conflicts.', obligationIds: [], medicationIds: [] }],
    discrepancies: [], carryForward: [], objective: null,
  }} />);
  expect(screen.getByRole('heading', { name: 'Dose times' })).toBeTruthy();
  expect(screen.getByText('The pinned time conflicts.')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

const todayHint = 'Generate schedule plans the rest of today, starting now.';
const wholeDayHint = 'Generate schedule plans the whole day.';
const futureHint = 'This day is planned automatically just after midnight. Generate it now if you need it sooner.';
const withSchedule = ['Try a change', 'Plan again'];
const withoutSchedule = ['Try a change', 'Generate schedule'];

it.each([
  ['approved', 'today', false, '2026-11-24T17:00:00Z', null, withSchedule],
  ['approved', 'past', false, '2026-11-25T20:00:00Z', null, withSchedule],
  ['approved', 'future', false, '2026-11-23T20:00:00Z', null, withSchedule],
  ['draft', 'today', false, '2026-11-24T17:00:00Z', todayHint, withoutSchedule],
  ['draft', 'today before the window opens', false, '2026-11-24T15:00:00Z', wholeDayHint, withoutSchedule],
  ['draft', 'past', false, '2026-11-25T20:00:00Z', wholeDayHint, withoutSchedule],
  ['draft', 'future', false, '2026-11-23T20:00:00Z', futureHint, withoutSchedule],
  ['needs-review', 'today', false, '2026-11-24T17:00:00Z', null, ['Recalculate all remaining doses', ...withSchedule]],
  ['needs-review', 'past', false, '2026-11-25T20:00:00Z', null, ['Recalculate all remaining doses', ...withSchedule]],
  ['needs-review', 'future', false, '2026-11-23T20:00:00Z', null, ['Recalculate all remaining doses', ...withSchedule]],
  ['approved', 'today', true, '2026-11-24T17:00:00Z', null, []],
  ['draft', 'today', true, '2026-11-24T17:00:00Z', null, []],
  ['needs-review', 'past', true, '2026-11-25T20:00:00Z', null, []],
] as const)('offers the actions for a %s day on %s (archived: %s)', async (scheduleStatus, _when, archived, now, hint, actions) => {
  vi.setSystemTime(new Date(now));
  stubSignedInFetch(vi.fn<typeof fetch>(async (input) => input === '/api/patients/patient/days/' + date
    ? Response.json({ ...initialDay, scheduleStatus }) : Response.json({ version: 1, medications: [], meetings: [] })));
  render(<MemoryRouter>
    <DayWorkspace patient={{ id: 'patient', name: 'Example patient', username: 'example.patient', version: 1, medicationWindow: null,
      archivedAt: archived ? '2026-01-01T00:00:00Z' : null }} date={date} active="Schedule" canCreate onPatientChanged={vi.fn()} />
  </MemoryRouter>);
  const bar = await screen.findByRole('region', { name: scheduleStatus === 'needs-review' ? 'Schedule needs review' : 'Schedule status' });
  expect(within(bar).queryAllByRole('button').map((button) => button.textContent)).toEqual(actions);
  for (const text of [todayHint, wholeDayHint, futureHint]) expect(Boolean(within(bar).queryByText(text))).toBe(text === hint);
});

it('explains both jobs in the Plan again and Try a change dialogs', async () => {
  const { open, user } = setup(() => Response.json([]), () => ({ ...initialDay, scheduleStatus: 'approved' }));
  await open();
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  const again = within(screen.getByRole('dialog', { name: 'Plan again' }));
  expect(again.getByText(/To plan the whole day again, choose 8:00 AM, when the medication window opens\./)).toBeTruthy();
  expect(again.getByRole('button', { name: 'Plan again and save' })).toBeTruthy();
  await user.click(again.getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  expect(within(screen.getByRole('dialog', { name: 'Try a change' }))
    .getByText('See what moves before you decide. Nothing is saved until you choose Save changes.')).toBeTruthy();
});

const changed = 'This day changed. Plan again using the refreshed settings.';
// The apply step finds that someone else changed the day.
function conflictOnce(scheduleStatus: 'approved' | 'draft', refreshed: DayPlan['scheduleStatus'] = scheduleStatus) {
  let day: DayPlan = { ...initialDay, scheduleStatus };
  let applies = 0;
  return setup((path) => {
    if (path.endsWith('/schedule-apply')) {
      applies += 1;
      if (applies === 1) {
        day = { ...day, version: 2, scheduleStatus: refreshed };
        return Response.json({ message: 'Scheduling context changed.', currentVersion: 2 }, { status: 409 });
      }
      day = { ...day, version: 3, scheduleStatus: 'approved' };
      return Response.json(day);
    }
    return Response.json({ id: 'proposal', result: {
      status: 'optimal', optimalityProven: true, inputVersion: day.version, assignments: [], unresolved: [], conflicts: [],
    } });
  }, () => day);
}

it('keeps the chosen time and says why when the day changed while planning again', async () => {
  const { open, user, request } = conflictOnce('approved');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Plan again' }));
  fireEvent.change(dialog.getByLabelText('Plan again from minute'), { target: { value: '17' } });
  await user.click(dialog.getByRole('button', { name: 'Plan again and save' }));
  expect((await dialog.findByRole('alert')).textContent).toBe(changed);
  expect(dialog.getByLabelText<HTMLInputElement>('Plan again from minute').value).toBe('17');
  expect(screen.queryByRole('region', { name: 'Schedule needs review' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Plan again and save' }));
  await screen.findByText('Proven optimal schedule');
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByText(changed)).toBeNull();
  const previews = request.mock.calls.filter(([path]) => String(path).endsWith('/schedule-preview'))
    .map(([, options]) => (JSON.parse(String(options?.body)) as { expectedVersion: number }).expectedVersion);
  expect(previews).toEqual([1, 2]);
});

it('drops the changed-day message when the Plan again dialog closes', async () => {
  const { open, user } = conflictOnce('approved');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  await user.click(screen.getByRole('button', { name: 'Plan again and save' }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Close' }));
  expect(screen.queryByText(changed)).toBeNull();
});

it('says why when the day changed while generating', async () => {
  const { open, user } = conflictOnce('draft');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  const bar = within(screen.getByRole('region', { name: 'Schedule status' }));
  await bar.findByText('This day changed. Generate again using the refreshed settings.');
  await user.click(bar.getByRole('button', { name: 'Generate schedule' }));
  await screen.findByText('Schedule ready');
  expect(screen.queryByText(/This day changed/)).toBeNull();
});

it('renders no empty action row on another tab after a day could not be generated', async () => {
  const { open, user } = setup((path) => path === '/api/medications' ? Response.json([]) : Response.json({ message: 'Failed.' }, { status: 500 }));
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  await screen.findByRole('region', { name: 'Schedule needs review' });
  await user.click(screen.getByRole('tab', { name: 'Medications' }));
  screen.getByRole('region', { name: 'Schedule needs review' });
  expect(document.querySelector('.schedule-jobs')).toBeNull();
});

async function saveTrial(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Try a change' }));
  await user.click(dialog.getByRole('checkbox'));
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await user.click(await dialog.findByRole('button', { name: 'Save changes' }));
  await screen.findByText('Schedule ready');
}

it('drops the changed-day message once the day is saved through Try a change', async () => {
  const { open, user } = conflictOnce('draft');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  await screen.findByText('This day changed. Generate again using the refreshed settings.');
  await saveTrial(user);
  expect(screen.queryByText(/This day changed/)).toBeNull();
  const again = screen.getByRole('button', { name: 'Plan again' });
  expect(again.classList.contains('primary')).toBe(false);
  await user.click(again);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the review but drops the message on close, and shows none after the day is resolved', async () => {
  const { open, user } = conflictOnce('approved', 'needs-review');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Plan again' }));
  await user.click(screen.getByRole('button', { name: 'Plan again and save' }));
  await screen.findAllByText(changed);
  await user.click(screen.getByRole('button', { name: 'Close' }));
  const review = within(screen.getByRole('region', { name: 'Schedule needs review' }));
  expect(screen.queryByText(changed)).toBeNull();
  review.getByRole('button', { name: 'Recalculate all remaining doses' });
  await saveTrial(user);
  expect(screen.queryByText(/This day changed/)).toBeNull();
});

it('shows no changed-day message after a day in review is saved another way', async () => {
  const { open, user } = conflictOnce('draft', 'needs-review');
  await open();
  await user.click(await screen.findByRole('button', { name: 'Generate schedule' }));
  await screen.findByText('This day changed. Plan again using the refreshed settings.');
  await saveTrial(user);
  expect(screen.queryByText(/This day changed/)).toBeNull();
  expect(screen.getByRole('button', { name: 'Plan again' }).classList.contains('primary')).toBe(false);
});
