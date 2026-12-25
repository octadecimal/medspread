import type { DaySummary, DaySummaryObligation, Patient, PatientDaySummary } from '@medspread/contracts';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../App';
import { stubSignedInFetch } from '../staff-test-fetch';
import { previousDate, unrecordedDoses } from './unrecorded';

const clinic = { timezone: 'America/Los_Angeles', medicationWindow: { start: '08:00', end: '19:00' } };
const today = '2026-11-25';
const yesterday = '2026-11-24';

function patient(id: string, name: string, archivedAt: string | null = null): Patient {
  return { id, name, username: id, version: 1, archivedAt, medicationWindow: null };
}

const alex = patient('alex', 'Alex Example');
const blair = patient('blair', 'Blair Example');

function dose(id: string, status: DaySummaryObligation['status'], currentPlannedAt: string | null = null): DaySummaryObligation {
  return { id, status, currentPlannedAt, ordinal: 1, medication: { rules: { name: 'Med ' + id, strengthForm: '' } } };
}

function day(obligations: DaySummaryObligation[], overrides: Partial<DaySummary> = {}): DaySummary {
  return {
    date: yesterday, timezone: clinic.timezone, scheduleStatus: 'approved', needsRefresh: false,
    obligations, scheduledCarryovers: [], receivedAdministrations: [], ...overrides,
  };
}

const statuses = day([
  dose('pending', 'pending', '2026-11-25T04:00:00Z'), dose('delayed', 'delayed', '2026-11-24T17:00:00Z'),
  dose('given', 'given'), dose('missed', 'missed'), dose('refused', 'refused'), dose('cancelled', 'cancelled'),
  dose('elsewhere', 'pending'),
], { receivedAdministrations: [{ obligationId: 'elsewhere' }] });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('lists only pending and delayed doses of active patients, earliest first', () => {
  const archived = patient('old', 'Old Example', '2026-11-01T00:00:00Z');
  const result = unrecordedDoses([alex, archived], [
    { patientId: alex.id, day: statuses }, { patientId: archived.id, day: day([dose('hidden', 'pending')]) },
  ], yesterday);
  expect(result.rows.map(({ patient: { id }, doses }) => [id, doses.map((item) => item.id)])).toEqual([['alex', ['delayed', 'pending']]]);
  expect(result).toMatchObject({ count: 2, incomplete: false });
});

it('orders doses by planned time and leaves untimed doses last', () => {
  const mixed = day([
    dose('late', 'pending', '2026-11-24T17:00:00Z'), dose('untimed', 'pending'), dose('early', 'pending', '2026-11-24T09:00:00Z'),
    dose('untimed-too', 'pending'),
  ]);
  const [row] = unrecordedDoses([alex], [{ patientId: alex.id, day: mixed }], yesterday).rows;
  expect(row?.doses.map(({ id }) => id)).toEqual(['early', 'late', 'untimed', 'untimed-too']);
});

it('includes a day never generated and tells a missing schedule from an unreadable one', () => {
  const draft = day([dose('untimed', 'pending')], { scheduleStatus: 'draft' });
  expect(unrecordedDoses([alex, blair], [
    { patientId: alex.id, day: draft }, { patientId: blair.id, issue: 'No schedule yet' },
  ], yesterday)).toMatchObject({ count: 1, incomplete: false });
  expect(unrecordedDoses([blair], [{ patientId: blair.id, issue: 'Schedule unavailable' }], yesterday).incomplete).toBe(true);
  expect(unrecordedDoses([blair], [], yesterday).incomplete).toBe(true);
});

it.each([
  ['2026-03-09', '2026-03-08'], ['2026-03-08', '2026-03-07'], ['2026-11-02', '2026-11-01'], ['2026-11-01', '2026-10-31'],
])('takes the previous clinic day of %s across clock changes', (date, expected) => {
  expect(previousDate(date)).toBe(expected);
});

function setup(path: string, summaries: PatientDaySummary[] | null, now = today + 'T18:00:00Z') {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(now));
  const requests = vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === '/api/runtime-config') return Response.json({ allowFutureAdministrations: false });
    if (url === '/api/staff/requests' || url === '/api/staff/requests/all') return Response.json([]);
    if (url === '/api/clinic-settings') return Response.json(clinic);
    if (url === '/api/patients') return Response.json([alex, blair]);
    if (url.startsWith('/api/staff/handoff/corrections?')) return Response.json([]);
    if (url.startsWith('/api/patient-day-summaries?date=')) {
      if (!url.endsWith('=' + yesterday)) return Response.json([alex, blair].map(({ id }) => ({ patientId: id, issue: 'No schedule yet' })));
      return summaries ? Response.json(summaries) : new Response(null, { status: 503 });
    }
    return new Response(null, { status: 404 });
  });
  stubSignedInFetch(requests);
  render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>);
  return requests;
}

const complete: PatientDaySummary[] = [{ patientId: alex.id, day: statuses }, { patientId: blair.id, issue: 'No schedule yet' }];
const partial: PatientDaySummary[] = [{ patientId: alex.id, day: statuses }, { patientId: blair.id, issue: 'Schedule unavailable' }];
const recorded: PatientDaySummary[] = [{ patientId: alex.id, day: day([dose('given', 'given')]) }, { patientId: blair.id, issue: 'No schedule yet' }];
const section = async () => within(await screen.findByRole('region', { name: 'Yesterday’s unrecorded doses' }));
const rounds = '/staff/rounds?date=' + yesterday;

it('links each unrecorded dose and yesterday’s rounds from Shift handoff', async () => {
  setup('/staff/handoff', complete);
  const handoff = await section();
  const link = await handoff.findByRole('link', { name: 'Alex Example · Med delayed · Dose 1' });
  expect(link.getAttribute('href')).toBe('/patients/alex/schedule?date=' + yesterday + '#dose-delayed');
  expect(handoff.getByRole('link', { name: 'Record in yesterday’s rounds' }).getAttribute('href')).toBe(rounds);
  expect(handoff.getByText(/9:00 AM/).parentElement?.textContent).toBe('Planned 9:00 AM · Delayed');
  expect(handoff.queryByText(/Med given|Med cancelled|Med elsewhere/)).toBeNull();
  expect(handoff.queryByRole('alert')).toBeNull();
});

it.each([
  ['an empty list', recorded, null, 'No unrecorded doses from yesterday.'],
  ['a failed load', null, 'Yesterday’s doses could not be loaded.', null],
  ['an unavailable patient', partial, 'Some of yesterday’s schedules are unavailable', 'Alex Example'],
  ['an unavailable patient and nothing listed', [{ patientId: blair.id, issue: 'Schedule unavailable' }, recorded[0]!],
    'Some of yesterday’s schedules are unavailable', null],
] satisfies [string, PatientDaySummary[] | null, string | null, string | null][])('reports %s on Shift handoff', async (_name, summaries, alert, text) => {
  setup('/staff/handoff', summaries);
  const handoff = await section();
  if (alert) expect((await handoff.findByRole('alert')).textContent).toContain(alert);
  if (text) expect(await handoff.findByText(text)).toBeTruthy();
  if (alert) expect(handoff.queryByText('No unrecorded doses from yesterday.')).toBeNull();
});

it.each([
  ['the count', complete, '2 doses from yesterday have no outcome.'],
  ['a partial count', partial, 'At least 2 doses from yesterday have no outcome. Some schedules are unavailable.'],
  ['a failed load', null, 'Yesterday’s unrecorded doses could not be loaded.'],
  ['an unreadable day with nothing listed', [{ patientId: blair.id, issue: 'Schedule unavailable' }, recorded[0]!],
    'Yesterday’s doses could not all be checked.'],
] satisfies [string, PatientDaySummary[] | null, string][])('shows %s on Today with a link to rounds', async (_name, summaries, text) => {
  setup('/', summaries);
  const link = await screen.findByRole('link', { name: 'Open yesterday’s rounds' });
  expect(link.getAttribute('href')).toBe(rounds);
  expect(link.parentElement?.textContent).toBe(text + ' Open yesterday’s rounds');
});

it('names each dose link with its strength and labels a day in another timezone', async () => {
  const strong = { ...dose('pending', 'pending', '2026-11-24T17:00:00Z'), medication: { rules: { name: 'Med', strengthForm: '10 mg' } } };
  setup('/staff/handoff', [
    { patientId: alex.id, day: day([strong], { timezone: 'America/New_York' }) }, { patientId: blair.id, issue: 'No schedule yet' },
  ]);
  const handoff = await section();
  const link = await handoff.findByRole('link', { name: 'Alex Example · Med · 10 mg · Dose 1' });
  expect(link.textContent).toBe('Med · 10 mg · Dose 1');
  expect(link.nextElementSibling?.textContent).toBe('Planned 12:00 PM · America/New_York · No outcome recorded');
});

it('keeps the line with the roster it was read for while a refresh is still reading yesterday', async () => {
  const requests = setup('/', complete);
  const link = await screen.findByRole('link', { name: 'Open yesterday’s rounds' });
  const line = link.parentElement!.textContent;
  const respond = requests.getMockImplementation()!;
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const added = patient('casey', 'Casey Example');
  requests.mockImplementation(async (input, options) => {
    const url = String(input);
    if (url === '/api/patients') return Response.json([alex, blair, added]);
    if (url.endsWith('=' + yesterday)) {
      await held;
      return Response.json([...complete, { patientId: added.id, issue: 'No schedule yet' }]);
    }
    return respond(input, options);
  });
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByText('3 active patients');
  expect(link.parentElement?.textContent).toBe(line);
  release();
});

it('shows no line on Today when every dose has an outcome', async () => {
  const requests = setup('/', recorded);
  await vi.waitFor(() => expect(requests.mock.calls.some(([url]) => String(url).endsWith('=' + yesterday))).toBe(true));
  await screen.findByRole('heading', { name: 'Needs attention' });
  expect(screen.queryByRole('link', { name: 'Open yesterday’s rounds' })).toBeNull();
});
