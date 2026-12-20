import { MemoryRouter } from 'react-router';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';

function enterTime(label: string, hour: string, minute: string, period: 'AM' | 'PM') {
  fireEvent.change(screen.getByLabelText(label + ' hour'), { target: { value: hour } });
  fireEvent.change(screen.getByLabelText(label + ' minute'), { target: { value: minute } });
  fireEvent.change(screen.getByLabelText(label + ' AM/PM'), { target: { value: period } });
}

function stubCatalogFetch(requests: typeof fetch, testingSettings = false) {
  stubSignedInFetch((async (input, options) => {
    if (String(input) === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    if (String(input) === '/api/staff/requests') return Response.json([]);
    if (String(input) === '/api/patients' || String(input) === '/api/events') return Response.json([]);
    if (!testingSettings && String(input) === '/api/clinic-settings') {
      return Response.json({ timezone: 'UTC', medicationWindow: { start: '08:00', end: '19:00' } });
    }
    return requests(input, options);
  }) satisfies typeof fetch);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('rerenders the Hookstate-backed meeting list after adding, editing and archiving', async () => {
  const user = userEvent.setup();
  const meeting = { id: 'test', name: 'Example meeting', startTime: '09:17', durationMinutes: 26, archivedAt: null };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json(meeting, { status: 201 }))
    .mockResolvedValueOnce(Response.json([meeting]))
    .mockResolvedValueOnce(Response.json({ ...meeting, name: 'Revised example meeting' }))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Events' }));
  await screen.findByText('No events yet.');
  await user.click(screen.getByRole('button', { name: 'Add event' }));
  await user.click(screen.getByLabelText('Save as a template'));
  await user.type(screen.getByLabelText('Name'), meeting.name);
  enterTime('Start time', '9', '17', 'AM');
  await user.type(screen.getByLabelText('Duration (minutes)'), String(meeting.durationMinutes));
  await user.click(screen.getByRole('button', { name: 'Save template' }));

  await screen.findByText(meeting.name);
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
    name: 'Example meeting', startTime: '09:17', durationMinutes: 26,
  });

  await user.click(screen.getByRole('button', { name: 'Edit Example meeting' }));
  expect(screen.getByRole('heading', { name: 'Events', level: 1 })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Event templates' }).textContent).toContain(meeting.name);
  await user.clear(screen.getByLabelText('Name'));
  await user.type(screen.getByLabelText('Name'), 'Revised example meeting');
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await screen.findByText('Revised example meeting');
  expect(screen.queryByText(meeting.name)).toBeNull();

  const archive = () => screen.getByRole('button', { name: 'Archive Revised example meeting' });
  archive().focus();
  await user.keyboard('{Enter}');
  expect(screen.getByText('Archive Revised example meeting?')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(4);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }));
  await user.keyboard('{Enter}');
  expect(requests).toHaveBeenCalledTimes(4);
  expect(screen.queryByText('Archive Revised example meeting?')).toBeNull();
  expect(document.activeElement).toBe(archive());

  await user.keyboard('{Enter}');
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Confirm archive' }));
  await user.keyboard('{Enter}');
  await screen.findByText('No active events.');
  expect(within(screen.getByRole('region', { name: 'Archived events' })).getByText('Revised example meeting')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Edit Revised example meeting' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Archived events' }));
  expect(requests).toHaveBeenNthCalledWith(5, '/api/meetings/test', { method: 'DELETE' });
  expect(requests).toHaveBeenCalledTimes(5);
});

it('keeps a stale catalog draft visible until staff reload the updated record', async () => {
  const user = userEvent.setup();
  const original = { id: 'test', name: 'Example meeting', startTime: '09:17', durationMinutes: 26, archivedAt: null };
  const latest = { ...original, durationMinutes: 37 };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([original]))
    .mockResolvedValueOnce(Response.json({ code: 'record-changed', message: 'This record has changed.' }, { status: 409 }))
    .mockResolvedValueOnce(Response.json([latest]));
  stubCatalogFetch(requests);
  render(<MemoryRouter initialEntries={['/meetings']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Edit Example meeting' }));
  const name = screen.getByLabelText<HTMLInputElement>('Name');
  await user.type(name, ' draft');
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await screen.findByRole('alert');
  expect(name.value).toBe('Example meeting draft');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save event' }).disabled).toBe(true);
  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string).expected).toEqual({
    name: original.name, startTime: original.startTime, durationMinutes: original.durationMinutes,
  });
  await user.click(screen.getByRole('button', { name: 'Discard draft and reload' }));
  await user.click(await screen.findByRole('button', { name: 'Edit Example meeting' }));
  expect(screen.getByLabelText<HTMLInputElement>('Duration (minutes)').value).toBe('37');
});

it('keeps medication archive confirmation available after a failed request', async () => {
  const user = userEvent.setup();
  const medication = {
    id: 'example', name: 'Example medication', archivedAt: null, strengthForm: '', doseInstructions: '',
    requiredCount: 0, dailyMaximum: 1, allowedWindows: [], fixedTimes: [],
    minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  };
  const other = { ...medication, id: 'other', name: 'Other medication' };
  let finishArchive!: (response: Response) => void;
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([medication, other]))
    .mockReturnValueOnce(new Promise((resolve) => { finishArchive = resolve; }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Archive Example medication' }));
  expect(screen.getByText('Archive Example medication?')).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Add medication' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Edit Other medication' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Archive Other medication' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Example medication' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Other medication' }).disabled).toBe(true);

  const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm archive' });
  const cancel = screen.getByRole<HTMLButtonElement>('button', { name: 'Cancel' });
  await user.click(confirm);
  expect(confirm.disabled).toBe(true);
  expect(cancel.disabled).toBe(true);
  expect(requests).toHaveBeenNthCalledWith(2, '/api/medications/example', { method: 'DELETE' });
  finishArchive(Response.json({ message: 'Archive unavailable.' }, { status: 500 }));

  expect((await screen.findByRole('alert')).textContent).toBe('Archive unavailable.');
  expect(confirm.disabled).toBe(false);
  expect(cancel.disabled).toBe(false);
  await user.click(cancel);
  expect(screen.getByRole('button', { name: 'Archive Example medication' })).toBe(document.activeElement);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows meeting start and end times across noon and midnight', async () => {
  const meetings = [
    { id: 'noon', name: 'Noon', startTime: '11:45', durationMinutes: 30, archivedAt: null },
    { id: 'midnight', name: 'Midnight', startTime: '23:30', durationMinutes: 90, archivedAt: null },
  ];
  stubCatalogFetch(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(meetings)));
  render(<MemoryRouter initialEntries={['/meetings']}><App /></MemoryRouter>);
  await screen.findByText('Noon');
  expect(screen.getByText('11:45 AM \u2013 12:15 PM · Every day')).toBeTruthy();
  expect(screen.getByText('11:30 PM \u2013 1:00 AM · Every day')).toBeTruthy();
});

it('orders meetings by start time on load and after editing', async () => {
  const user = userEvent.setup();
  const meeting = (id: string, name: string, startTime: string, archivedAt: string | null = null) =>
    ({ id, name, startTime, durationMinutes: 30, archivedAt });
  const early = meeting('early', 'Z early', '08:00');
  const late = meeting('late', 'A late', '15:00');
  const same = meeting('same', 'B same', '08:00');
  const archivedLate = meeting('archived-late', 'A archived late', '18:00', '2026-11-24');
  const archivedEarly = meeting('archived-early', 'Z archived early', '07:00', '2026-11-24');
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([late, same, early, archivedLate, archivedEarly]))
    .mockResolvedValueOnce(Response.json({ ...late, startTime: '07:00' }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/meetings']}><App /></MemoryRouter>);
  await screen.findByText(early.name);
  const names = (region: string) => within(screen.getByRole('region', { name: region }))
    .getAllByRole('listitem').map((item) => item.querySelector('strong')?.textContent);
  expect(names('Event templates')).toEqual(['B same', 'Z early', 'A late']);
  expect(names('Archived events')).toEqual(['Z archived early', 'A archived late']);

  await user.click(screen.getByRole('button', { name: 'Edit A late' }));
  enterTime('Start time', '7', '00', 'AM');
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await waitFor(() => expect(names('Event templates')).toEqual(['A late', 'B same', 'Z early']));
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
  await user.click(await screen.findByRole('link', { name: 'Medications' }));
  await screen.findByText(archived.name);
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  expectEditor('Add medication');
  expect(screen.queryByRole('navigation', { name: 'Breadcrumb' })).toBeNull();
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Discard this draft');
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
  expect(screen.getByText(archived.name)).toBeTruthy();
  expect(requests).toHaveBeenCalledTimes(1);

  expect(screen.getByRole('button', { name: 'Edit Active example' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: archived.name })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Edit Active example' }));
  expectEditor('Edit medication');
  await user.click(screen.getByRole('tab', { name: 'Timing' }));
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Window timing preference' }).value).toBe('any');
  await user.click(screen.getByRole('tab', { name: 'Basics' }));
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

it('shows medication details and returns there after editing', async () => {
  const user = userEvent.setup();
  const medication = {
    id: 'existing', name: 'Active example', archivedAt: null, strengthForm: '10 mg tablet', doseInstructions: 'With food\nAt breakfast',
    requiredCount: 0, dailyMaximum: 3, minIntervalMinutes: 90, maxIntervalMinutes: 60,
    allowedWindows: [{ start: '08:00', end: '12:30' }], windowTimingPreference: 'prefer-start', fixedTimes: ['09:00'],
    separations: [{ medicationId: 'archived', minimumMinutes: 30 }],
  };
  const archived = { ...medication, id: 'archived', name: 'Old medicine', archivedAt: '2026-11-24' };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([medication, archived]))
    .mockResolvedValueOnce(Response.json({ ...medication, name: 'Revised example' }));
  stubCatalogFetch(requests);
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  const name = await screen.findByRole('button', { name: medication.name });
  name.focus();
  await user.keyboard('{Enter}');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: medication.name, level: 1 }));
  expect(screen.getByText('10 mg tablet')).toBeTruthy();
  expect(screen.getByText(/With food/).textContent).toBe('With food\nAt breakfast');
  expect(screen.getByText('Required doses per day')).toBeTruthy();
  expect(screen.getByText('Maximum doses per day')).toBeTruthy();
  expect(screen.getByText('Minimum time between doses')).toBeTruthy();
  expect(screen.getByText('Maximum time between doses')).toBeTruthy();
  expect(screen.getByText('0')).toBeTruthy();
  expect(screen.getByText('3')).toBeTruthy();
  expect(screen.getByText('1 hour 30 minutes')).toBeTruthy();
  expect(screen.getByText('1 hour')).toBeTruthy();
  expect(screen.getByText('8:00 AM – 12:30 PM')).toBeTruthy();
  expect(screen.getByText('Prefer start of window')).toBeTruthy();
  expect(within(screen.getByRole('main')).getByText('9:00 AM')).toBeTruthy();
  expect(screen.getByText(/Old medicine.*30 minutes/)).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit medication', level: 1 }));
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: medication.name, level: 1 }));
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.clear(screen.getByRole('textbox', { name: 'Name' }));
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Revised example');
  await user.click(screen.getByRole('button', { name: 'Save medication' }));
  expect(await screen.findByRole('heading', { name: 'Revised example', level: 1 })).toBe(document.activeElement);
  await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Medications' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
  await user.click(screen.getByRole('button', { name: 'Revised example' }));
  await user.click(screen.getByRole('button', { name: 'Edit' }));
  await user.click(within(screen.getByRole('navigation', { name: 'Breadcrumb' })).getByRole('button', { name: 'Medications' }));
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Medications', level: 1 }));
});

it('omits optional medication details when unset', async () => {
  const medication = {
    id: 'empty', name: 'Empty example', archivedAt: null, strengthForm: '', doseInstructions: '',
    requiredCount: 0, dailyMaximum: 1, minIntervalMinutes: null, maxIntervalMinutes: null,
    allowedWindows: [], windowTimingPreference: 'any', fixedTimes: [], separations: [],
  };
  stubCatalogFetch(vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json([medication])));
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);
  await userEvent.setup().click(await screen.findByRole('button', { name: medication.name }));
  expect(screen.getByText('Required doses per day')).toBeTruthy();
  expect(screen.getByText('Maximum doses per day')).toBeTruthy();
  for (const label of ['Minimum time between doses', 'Maximum time between doses', 'Allowed windows', 'Window timing preference', 'Fixed times', 'Separation']) {
    expect(screen.queryByText(label)).toBeNull();
  }
});

it('saves a medication with zero required doses and blank descriptions', async () => {
  const user = userEvent.setup();
  const medication = {
    name: 'Example A', strengthForm: '', doseInstructions: '', requiredCount: 0, dailyMaximum: 2,
    allowedWindows: [], windowTimingPreference: 'prefer-start', fixedTimes: [], minIntervalMinutes: null, maxIntervalMinutes: null, separations: [],
  };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({ ...medication, id: 'test', archivedAt: null }, { status: 201 }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Medications' }));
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
  await user.click(await screen.findByRole('link', { name: 'Medications' }));
  await screen.findByText('Example B');
  await user.click(screen.getByRole('button', { name: 'Add medication' }));
  await user.type(screen.getByLabelText('Name'), 'Example A');
  await user.type(screen.getByLabelText('Required daily count'), '2');
  await user.type(screen.getByLabelText('Daily maximum'), '1');
  await user.click(screen.getByRole('tab', { name: 'Details' }));
  await user.type(screen.getByLabelText('Strength and form'), 'Test form');
  await user.type(screen.getByLabelText('Dose instructions'), 'Fictional instructions');
  await user.click(screen.getByRole('tab', { name: 'Timing' }));
  const preference = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Window timing preference' });
  expect(Array.from(preference.options, (option) => option.textContent)).toEqual(['Prefer start of window', 'Any time in window']);
  expect(preference.selectedOptions[0]?.textContent).toBe('Prefer start of window');
  await user.selectOptions(preference, screen.getByRole('option', { name: 'Any time in window' }));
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
  const count = screen.getByRole('spinbutton', { name: 'Required daily count' });
  expect(count.getAttribute('aria-invalid')).toBe('true');
  const countDescription = count.getAttribute('aria-describedby')?.split(' ').map((id) => document.getElementById(id)?.textContent);
  expect(countDescription).toEqual([
    '0 means no doses are scheduled unless overridden for a patient or day.',
    'Required count cannot exceed the daily maximum.',
  ]);

  expect(JSON.parse(requests.mock.calls[1]![1]!.body as string)).toEqual({
    name: 'Example A',
    strengthForm: 'Test form',
    doseInstructions: 'Fictional instructions',
    requiredCount: 2,
    dailyMaximum: 1,
    allowedWindows: [{ start: '08:00', end: '10:00' }],
    windowTimingPreference: 'any',
    fixedTimes: ['09:00'],
    minIntervalMinutes: null,
    maxIntervalMinutes: null,
    separations: [{ medicationId: target.id, minimumMinutes: 12 }],
  });
});

it('shows the saved clinic timezone and medication window and lets the user edit them', async () => {
  const user = userEvent.setup();
  const original = { timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } };
  const saved = { timezone: 'Europe/Paris', medicationWindow: { start: '07:15', end: '18:30' } };
  vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['America/Los_Angeles', 'UTC', 'Europe/Paris']);
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(original))
    .mockResolvedValueOnce(Response.json(original))
    .mockResolvedValueOnce(Response.json(saved));
  stubCatalogFetch(requests, true);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('link', { name: 'Settings' }));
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
  expect((screen.getByLabelText('IANA timezone') as HTMLInputElement).value).toBe(saved.timezone);
  expect(JSON.parse(requests.mock.calls[2]![1]!.body as string)).toEqual({ ...saved, expected: original });
});

it('keeps a saved legacy timezone suggestion and tolerates missing timezone data', async () => {
  vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { supportedValuesOf: undefined }));
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ timezone: 'UTC' }))
    .mockResolvedValueOnce(Response.json({ timezone: 'US/Pacific', medicationWindow: { start: '07:00', end: '19:00' } }));
  stubCatalogFetch(requests, true);

  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  await userEvent.setup().click(await screen.findByRole('link', { name: 'Settings' }));
  const timezone = await screen.findByLabelText('IANA timezone');
  expect([...document.querySelectorAll<HTMLOptionElement>('#timezones option')].map(option => option.value)).toEqual(['America/Los_Angeles', 'UTC', 'US/Pacific']);
  expect((timezone as HTMLInputElement).value).toBe('US/Pacific');
});

it('selects event weekdays and displays validation beside the day controls', async () => {
  const user = userEvent.setup();
  const meeting = { id: 'test', name: 'Example meeting', startTime: '09:17', durationMinutes: 26, archivedAt: null };
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([meeting]))
    .mockResolvedValueOnce(Response.json({ errors: [{ field: 'weekdays', message: 'Choose at least one day.' }] }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ ...meeting, weekdays: [1, 2, 3, 4, 5] }));
  stubCatalogFetch(requests);

  render(<MemoryRouter initialEntries={['/meetings']}><App /></MemoryRouter>);
  await user.click(await screen.findByRole('button', { name: 'Edit Example meeting' }));
  const repeats = screen.getByRole('group', { name: 'Repeats on' });
  const checkboxes = within(repeats).getAllByRole<HTMLInputElement>('checkbox');
  expect(checkboxes).toHaveLength(7);
  expect(checkboxes.every((checkbox) => checkbox.checked)).toBe(true);
  for (const checkbox of checkboxes) await user.click(checkbox);
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await within(repeats).findByText('Choose at least one day.');
  await user.click(within(repeats).getByRole('button', { name: 'Weekdays' }));
  expect(checkboxes.map(({ checked }) => checked)).toEqual([true, true, true, true, true, false, false]);
  await user.click(within(repeats).getByRole('button', { name: 'Every day' }));
  expect(checkboxes.every((checkbox) => checkbox.checked)).toBe(true);
  await user.click(within(repeats).getByRole('button', { name: 'Weekdays' }));
  await user.click(screen.getByRole('button', { name: 'Save event' }));
  await screen.findByText(/· Weekdays/);
  expect(JSON.parse(requests.mock.calls[2]![1]!.body as string).weekdays).toEqual([1, 2, 3, 4, 5]);
});

it('keeps fixed-time validation on its draft row when a preceding row is removed', async () => {
  const user = userEvent.setup();
  const requests = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json([]))
    .mockResolvedValueOnce(Response.json({
      errors: [{ field: 'fixedTimes.1', message: 'Fixed times must be unique.' }],
    }, { status: 400 }));
  stubCatalogFetch(requests);
  render(<MemoryRouter initialEntries={['/medications']}><App /></MemoryRouter>);

  await user.click(await screen.findByRole('button', { name: 'Add medication' }));
  await user.type(screen.getByLabelText('Name'), 'Fictional medication');
  await user.type(screen.getByLabelText('Required daily count'), '2');
  await user.type(screen.getByLabelText('Daily maximum'), '2');
  await user.click(screen.getByRole('tab', { name: 'Timing' }));
  await user.click(screen.getByRole('button', { name: 'Add fixed time' }));
  enterTime('Fixed time', '9', '30', 'AM');
  await user.click(screen.getByRole('button', { name: 'Add fixed time' }));
  fireEvent.change(screen.getAllByLabelText('Fixed time hour')[1]!, { target: { value: '9' } });
  fireEvent.change(screen.getAllByLabelText('Fixed time minute')[1]!, { target: { value: '30' } });
  fireEvent.change(screen.getAllByLabelText('Fixed time AM/PM')[1]!, { target: { value: 'AM' } });
  await user.click(screen.getByRole('button', { name: 'Save medication' }));
  await screen.findByRole('alert');
  await user.click(screen.getByRole('button', { name: 'Remove fixed time 1' }));

  expect((screen.getByLabelText('Fixed time minute') as HTMLInputElement).value).toBe('30');
  const describedGroup = screen.getAllByRole('group').find((group) =>
    document.getElementById(group.getAttribute('aria-describedby') ?? '')?.textContent === 'Fixed times must be unique.');
  expect(describedGroup).toBeDefined();
});
