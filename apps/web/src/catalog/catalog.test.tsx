import { MemoryRouter } from 'react-router';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { Medication, MedicationInput } from '@medspread/contracts';
import { App } from '../App';

function enterTime(label: string, hour: string, minute: string, period: 'AM' | 'PM') {
  fireEvent.change(screen.getByLabelText(label + ' hour'), { target: { value: hour } });
  fireEvent.change(screen.getByLabelText(label + ' minute'), { target: { value: minute } });
  fireEvent.change(screen.getByLabelText(label + ' AM/PM'), { target: { value: period } });
}

function stubCatalogFetch(requests: typeof fetch) {
  vi.stubGlobal('fetch', (async (input, options) => {
    if (String(input) === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    if (String(input) === '/api/patients') return Response.json([]);
    return requests(input, options);
  }) satisfies typeof fetch);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const seededMedications: MedicationInput[] = [
  { name: 'Hydroxyzine', strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 4,
    minIntervalMinutes: 240, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [] },
  { name: 'Muscle Relaxer', strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 4,
    minIntervalMinutes: 240, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [] },
  { name: 'Valium', strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 4,
    minIntervalMinutes: null, maxIntervalMinutes: null,
    allowedWindows: [{ start: '06:00', end: '08:00' }, { start: '11:00', end: '13:00' },
      { start: '16:00', end: '18:00' }, { start: '20:00', end: '22:00' }], fixedTimes: [], separations: [] },
  { name: 'Naltrexone', strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: ['21:00'], separations: [] },
];

it('seeds the debug medications with their rules once, and hides seeding while editing', async () => {
  const user = userEvent.setup();
  const records: Medication[] = [];
  const created: MedicationInput[] = [];
  let finishFirst!: () => void;
  const firstPost = new Promise<void>((resolve) => { finishFirst = resolve; });
  stubCatalogFetch(async (_path, options) => {
    if (options?.method !== 'POST') return Response.json(records);
    const input = JSON.parse(String(options.body)) as MedicationInput;
    created.push(input);
    if (created.length === 1) await firstPost;
    const record = { ...input, id: String(records.length), archivedAt: null };
    records.push(record);
    return Response.json(record, { status: 201 });
  });
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  await screen.findByText('No medications yet.');
  const seed = screen.getByRole<HTMLButtonElement>('button', { name: 'Seed medications' });
  await user.click(seed);
  expect(seed.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add medication' }).disabled).toBe(true);
  fireEvent.click(seed);
  await act(async () => { finishFirst(); });
  expect(await screen.findByText('Naltrexone')).toBeTruthy();
  expect(created).toEqual(seededMedications);
  await user.click(seed);
  expect(records).toHaveLength(4);
  expect(created).toHaveLength(4);
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  expect(screen.queryByRole('button', { name: 'Seed medications' })).toBeNull();
});

it('preserves edited and archived medication names and retries a partial seed without duplicates', async () => {
  const user = userEvent.setup();
  const existing = { ...seededMedications[0]!, name: ' hydroXYZine ', strengthForm: 'Existing edited form',
    requiredCount: 2, id: 'existing', archivedAt: null };
  const archived = { ...seededMedications[2]!, id: 'archived', archivedAt: '2026-11-24T12:00:00Z' };
  const records: Medication[] = [existing, archived];
  const created: MedicationInput[] = [];
  let fail = true;
  stubCatalogFetch(async (_path, options) => {
    if (options?.method !== 'POST') return Response.json(records);
    const input = JSON.parse(String(options.body)) as MedicationInput;
    if (input.name === 'Naltrexone' && fail) {
      fail = false;
      return Response.json({ message: 'Could not seed Naltrexone.' }, { status: 503 });
    }
    created.push(input);
    const record = { ...input, id: 'new-' + records.length, archivedAt: null };
    records.push(record);
    return Response.json(record, { status: 201 });
  });
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  await screen.findByText('Existing edited form · 2 required daily · 4 maximum');
  await user.click(screen.getByRole('button', { name: 'Seed medications' }));
  expect((await screen.findByRole('alert')).textContent).toBe('Could not seed Naltrexone.');
  expect(screen.getByText('Muscle Relaxer')).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Seed medications' }));
  expect(await screen.findByText('Naltrexone')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(created).toEqual([seededMedications[1], seededMedications[3]]);
  expect(records).toEqual([existing, archived,
    { ...seededMedications[1], id: 'new-2', archivedAt: null },
    { ...seededMedications[3], id: 'new-3', archivedAt: null }]);
  expect(within(screen.getByRole('region', { name: 'Archived medications' })).getByText('Valium')).toBeTruthy();
  expect(screen.getByText('Existing edited form · 2 required daily · 4 maximum')).toBeTruthy();
});

it('hides medication seeding outside a debug build', async () => {
  vi.stubEnv('DEV', false);
  stubCatalogFetch(async () => Response.json([]));
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  await screen.findByText('No medications yet.');
  expect(screen.queryByRole('button', { name: 'Seed medications' })).toBeNull();
});

it('rerenders the Hookstate-backed meeting list after adding, editing and archiving', async () => {
  const user = userEvent.setup();
  const meeting = { id: 'test', name: 'Example meeting', startTime: '09:17', durationMinutes: 26, archivedAt: null };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json(meeting, { status: 201 }))
    .mockResolvedValueOnce(Response.json({ ...meeting, name: 'Revised example meeting' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({
      ...meeting, name: 'Revised example meeting', archivedAt: '2026-11-24T12:00:00.000Z',
    }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(screen.getByRole('link', { name: 'Meetings' }));
  await screen.findByText('No meetings yet.');
  await user.click(screen.getByRole('button', { name: 'Add meeting' }));
  await user.type(screen.getByLabelText('Name'), meeting.name);
  enterTime('Start time', '9', '17', 'AM');
  await user.type(screen.getByLabelText('Duration (minutes)'), String(meeting.durationMinutes));
  await user.click(screen.getByRole('button', { name: 'Save meeting' }));

  await screen.findByText(meeting.name);
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
    name: 'Example meeting', startTime: '09:17', durationMinutes: 26,
  });

  await user.click(screen.getByRole('button', { name: 'Edit Example meeting' }));
  expect(screen.getByRole('heading', { name: 'Meetings', level: 1 })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Meetings' }).textContent).toContain(meeting.name);
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Revised example meeting');
  await user.click(screen.getByRole('button', { name: 'Save meeting' }));
  await screen.findByText('Revised example meeting');
  expect(screen.queryByText(meeting.name)).toBeNull();

  await user.click(screen.getByRole('button', { name: 'Archive Revised example meeting' }));
  await screen.findByText('No active meetings.');
  expect(screen.getByText('Revised example meeting')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Edit Revised example meeting' })).toBeNull();
});

it('shows a breadcrumb for existing medication edits and keeps drafts when returning to Basics', async () => {
  const user = userEvent.setup();
  const medication = {
    id: 'existing', name: 'Active example', archivedAt: null, strengthForm: '', doseInstructions: '',
    requiredCount: 0, dailyMaximum: 1, allowedWindows: [], fixedTimes: [],
    minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  };
  const archived = { ...medication, id: 'archived', name: 'Archived example', archivedAt: '2026-11-24T12:00:00Z' };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([medication, archived]))
    .mockResolvedValueOnce(Response.json({ ...medication, name: 'Revised example' }));
  stubCatalogFetch(requests);

  function expectEditor(title: string) {
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: title, level: 1 }));
    expect(screen.getByRole('group', { name: title })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Medications' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Archived medications' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add medication' })).toBeNull();
  }

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(screen.getByRole('link', { name: 'Medications' }));
  await screen.findByText(archived.name);
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  expectEditor('Add medication');
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Discard this draft');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
  expect(screen.getByText(archived.name)).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole('button', { name: 'Edit Active example' }));
  expectEditor('Edit medication');
  const breadcrumb = within(screen.getByRole('navigation', { name: 'Breadcrumb' }));
  expect(breadcrumb.getByText('Basics').getAttribute('aria-current')).toBe('page');
  const name = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name' });
  expect(name.value).toBe(medication.name);
  await user.clear(name);
  await user.type(name, 'Revised example');
  await user.click(screen.getByRole('tab', { name: 'Details' }));
  expect(breadcrumb.getByText('Details').getAttribute('aria-current')).toBe('page');
  await user.type(screen.getByRole('textbox', { name: 'Strength and form' }), 'Draft form');
  breadcrumb.getByRole('button', { name: medication.name }).focus();
  await user.keyboard('{Enter}');
  expect(breadcrumb.getByText('Basics').getAttribute('aria-current')).toBe('page');
  expect(screen.getByRole('tab', { name: 'Basics', selected: true })).toBeTruthy();
  expect(name.value).toBe('Revised example');
  expect(requests).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Save medication' }));
  expect(await screen.findByText('Revised example')).toBeTruthy();
  expect(screen.getByText(archived.name)).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
  expect(screen.queryByRole('button', { name: 'Save medication' })).toBeNull();
  expect(requests).toHaveBeenNthCalledWith(2, '/api/medications/existing', expect.objectContaining({ method: 'PUT' }));
  expect(JSON.parse(String(requests.mock.calls[1]?.[1]?.body)).name).toBe('Revised example');
  expect(JSON.parse(String(requests.mock.calls[1]?.[1]?.body)).strengthForm).toBe('Draft form');
  await user.click(screen.getByRole('button', { name: 'Edit Revised example' }));
  await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Medications' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  expect(requests).toHaveBeenCalledTimes(2);
});

it('saves a medication with zero required doses and blank descriptions', async () => {
  const user = userEvent.setup();
  const medication = {
    name: 'Example A', strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 2,
    allowedWindows: [], fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ ...medication, id: 'test', archivedAt: null }, { status: 201 }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(screen.getByRole('link', { name: 'Medications' }));
  await screen.findByText('No medications yet.');
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  const basics = screen.getByRole('tab', { name: 'Basics', selected: true });
  const details = screen.getByRole('tab', { name: 'Details' });
  const separation = screen.getByRole('tab', { name: 'Separation' });
  expect(screen.getByRole('tabpanel', { name: 'Basics' }).id).toBe(basics.getAttribute('aria-controls'));
  expect(screen.getAllByRole('tabpanel')).toHaveLength(1);
  await user.click(basics);
  await user.keyboard('{ArrowRight}');
  expect(document.activeElement).toBe(details);
  expect(details.tabIndex).toBe(0);
  expect(basics.tabIndex).toBe(-1);
  await user.keyboard('{End}');
  expect(document.activeElement).toBe(separation);
  await user.keyboard('{ArrowRight}{ArrowLeft}');
  expect(document.activeElement).toBe(separation);
  await user.keyboard('{Home}');
  expect(document.activeElement).toBe(basics);
  expect(screen.getByRole('tab', { name: 'Basics', selected: true })).toBe(basics);
  await user.type(screen.getByLabelText('Name'), medication.name);
  await user.type(screen.getByLabelText('Required daily count'), '0');
  await user.type(screen.getByLabelText('Daily maximum'), '2');
  await user.click(screen.getByRole('button', { name: 'Save medication' }));

  await screen.findByText('0 required daily · 2 maximum');
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual(medication);
});

it('sends manually entered medication rules and keeps the form open for field errors', async () => {
  const user = userEvent.setup();
  const target = {
    id: '0ca6f353-bd2b-4763-a1aa-bb632f00ebd7',
    name: 'Example B',
    strengthForm: 'Test form',
    doseInstructions: 'Fictional instructions',
    archivedAt: null,
    requiredCount: 1,
    dailyMaximum: 1,
    allowedWindows: [],
    fixedTimes: [],
    minIntervalMinutes: null,
    maxIntervalMinutes: null,
    separations: [],
  };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([target]))
    .mockResolvedValueOnce(Response.json({
      statusCode: 400,
      errors: [{ field: 'requiredCount', message: 'Required count cannot exceed the daily maximum.' }],
    }, { status: 400 }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(screen.getByRole('link', { name: 'Medications' }));
  await screen.findByText('Example B');
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  await user.type(screen.getByLabelText('Name'), 'Example A');
  await user.type(screen.getByLabelText('Required daily count'), '2');
  await user.type(screen.getByLabelText('Daily maximum'), '1');
  await user.click(screen.getByRole('tab', { name: 'Details' }));
  await user.type(screen.getByLabelText('Strength and form'), 'Test form');
  await user.type(screen.getByLabelText('Dose instructions'), 'Fictional instructions');
  await user.click(screen.getByRole('tab', { name: 'Timing' }));
  await user.click(screen.getByRole('button', { name: 'Add window' }));
  enterTime('Window start', '8', '00', 'AM');
  enterTime('Window end', '10', '00', 'AM');
  await user.click(screen.getByRole('button', { name: 'Add fixed time' }));
  enterTime('Fixed time', '9', '00', 'AM');
  await user.click(screen.getByRole('button', { name: 'Add fixed time' }));
  await user.click(screen.getByRole('button', { name: 'Remove fixed time 2' }));
  await user.click(screen.getByRole('tab', { name: 'Separation' }));
  await user.click(screen.getByRole('button', { name: 'Add separation' }));
  await user.selectOptions(screen.getByLabelText('Separate from'), target.id);
  await user.type(screen.getByLabelText('Minimum separation (minutes)'), '12');
  await user.click(screen.getByRole('button', { name: 'Save medication' }));

  expect((await screen.findByRole('alert')).textContent).toContain('requiredCount');
  expect(screen.getByRole('heading', { name: 'Add medication', level: 1 })).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Medications' })).toBeNull();
  expect(screen.getByRole('tab', { name: 'Basics', selected: true })).toBeTruthy();
  expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Example A');
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
    name: 'Example A',
    strengthForm: 'Test form',
    doseInstructions: 'Fictional instructions',
    requiredCount: 2,
    dailyMaximum: 1,
    allowedWindows: [{ start: '08:00', end: '10:00' }],
    fixedTimes: ['09:00'],
    minIntervalMinutes: null,
    maxIntervalMinutes: null,
    separations: [{ medicationId: target.id, minimumMinutes: 12 }],
  });
});

it('defaults the clinic timezone and medication window and rerenders after an explicit save', async () => {
  const user = userEvent.setup();
  const saved = { timezone: 'Europe/Paris', medicationWindow: { start: '07:15', end: '18:30' } };
  vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['America/Los_Angeles', 'UTC', 'Europe/Paris']);
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(null))
    .mockResolvedValueOnce(Response.json(saved));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(screen.getByRole('link', { name: 'Settings' }));
  const timezone = await screen.findByLabelText('IANA timezone');
  expect(timezone.getAttribute('list')).toBe('timezones');
  expect([...document.querySelectorAll<HTMLOptionElement>('#timezones option')].map(option => option.value))
    .toEqual(['America/Los_Angeles', 'UTC', 'Europe/Paris']);
  const start = screen.getByLabelText('Medication window start hour');
  const end = screen.getByLabelText('Medication window end hour');
  expect((timezone as HTMLInputElement).value).toBe('America/Los_Angeles');
  expect((start as HTMLInputElement).value).toBe('6');
  expect((end as HTMLInputElement).value).toBe('10');
  expect(screen.getByLabelText<HTMLInputElement>('Medication window start minute').value).toBe('00');
  expect(screen.getByLabelText<HTMLInputElement>('Medication window end minute').value).toBe('00');
  expect(screen.getByLabelText<HTMLSelectElement>('Medication window start AM/PM').value).toBe('AM');
  expect(screen.getByLabelText<HTMLSelectElement>('Medication window end AM/PM').value).toBe('PM');
  fireEvent.change(timezone, { target: { value: 'Europe/Paris' } });
  enterTime('Medication window start', '7', '15', 'AM');
  enterTime('Medication window end', '6', '30', 'PM');
  await user.click(screen.getByRole('button', { name: 'Save clinic settings' }));

  await screen.findByText('Settings saved.');
  expect(screen.queryByText('Set the clinic timezone and medication window to configure the clinic.')).toBeNull();
  expect((screen.getByLabelText('IANA timezone') as HTMLInputElement).value).toBe(saved.timezone);
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual(saved);
});

it('keeps a saved legacy timezone suggestion and tolerates missing timezone data', async () => {
  vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { supportedValuesOf: undefined }));
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ timezone: 'US/Pacific', medicationWindow: { start: '07:00', end: '19:00' } }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await userEvent.setup().click(screen.getByRole('link', { name: 'Settings' }));
  const timezone = await screen.findByLabelText('IANA timezone');
  expect([...document.querySelectorAll<HTMLOptionElement>('#timezones option')].map(option => option.value)).toEqual(['America/Los_Angeles', 'UTC', 'US/Pacific']);
  expect((timezone as HTMLInputElement).value).toBe('US/Pacific');
});
