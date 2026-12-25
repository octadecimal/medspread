import type { DayPlan, RegimenMedication, ScheduleProposal } from '@medspread/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useScheduleReview } from './schedule-review';
import type { useScheduleUpdates } from './schedule-updates';

const date = '2026-11-24';
const medication: RegimenMedication = {
  medicationId: 'medication', regimenStartAt: null, rules: {
    name: 'Practice tablet', strengthForm: '', doseInstructions: '', requiredCount: 1, dailyMaximum: 1,
    minIntervalMinutes: null, maxIntervalMinutes: null, allowedWindows: [], fixedTimes: [], separations: [],
  },
};
const day: DayPlan = {
  id: 'day', patientId: 'patient', patientVersion: 1, date, timezone: 'UTC', version: 4, windowSource: 'clinic',
  medicationWindow: { start: '08:00', end: '19:00' }, scheduleStatus: 'approved', scheduleFrom: null,
  needsRefresh: false, refreshReview: null, medications: [], scheduledCarryovers: [], scheduleCarryForward: [], receivedAdministrations: [],
  meetings: [{ id: 'group', source: 'patient', meetingId: 'catalog-group', rules: { name: 'Demo group', startTime: '09:00', durationMinutes: 30 } }],
  obligations: [{
    id: 'dose', dayMedicationId: 'medication-on-day', medication, ordinal: 1, status: 'pending',
    originalScheduledAt: date + 'T08:30:00Z', currentPlannedAt: date + 'T08:30:00Z', pinnedAt: null, cancellationReason: null,
  }],
};
const result: ScheduleProposal['result'] = {
  status: 'optimal', inputVersion: day.version, optimalityProven: true, unresolved: [],
  conflicts: [], discrepancies: [], carryForward: [], objective: null,
  assignments: [{
    obligationId: 'dose', medicationId: 'medication', ownerDayId: day.id, scheduledAt: date + 'T10:30:00Z',
    previousAt: date + 'T08:30:00Z', localTime: '10:30', offset: '+00:00',
  }],
};

beforeEach(() => {
  Object.defineProperties(HTMLDialogElement.prototype, {
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup(proposed: ScheduleProposal['result'] = result, initial = day) {
  const updated = { ...day, version: day.version + 1 };
  const requests = vi.fn<typeof fetch>(async (path) => String(path).endsWith('schedule-preview')
    ? Response.json({ id: 'proposal', dayId: day.id, result: proposed })
    : Response.json(updated));
  const update = vi.fn(() => true);
  const schedule: ReturnType<typeof useScheduleUpdates> = {
    busy: false, notice: undefined, failure: undefined, editSaved: vi.fn(), administrationSaved: vi.fn(),
    manualSaved: update, retry: vi.fn(), recalculateRemaining: vi.fn(), isCurrent: () => true,
  };
  const user = userEvent.setup();
  vi.stubGlobal('fetch', requests);
  function TestReview({ current = initial }: { current?: DayPlan }) {
    return useScheduleReview({
      day: current, schedule, refresh: vi.fn(), review: vi.fn(), timingHref: '#timing-conflicts',
      archived: false, busy: false, onScheduleTab: true,
    }).notice;
  }
  const view = render(<TestReview />);
  return { user, requests, update, updated, refresh: () => view.rerender(<TestReview current={updated} />) };
}

it('compares the proposed changes without applying and sends only a reviewed proposal when asked to apply', async () => {
  const { user, requests, update, updated } = setup();
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Try a change' }));
  const group = dialog.getByRole('combobox', { name: 'Move event' });
  await user.selectOptions(group, 'group');
  const start = dialog.getByRole('spinbutton', { name: 'New event start hour' });
  await user.clear(start);
  await user.type(start, '10');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  const comparison = await dialog.findByRole('table', { name: 'Schedule comparison' });
  expect(comparison.textContent).toContain('8:30 AM');
  expect(comparison.textContent).toContain('10:30 AM');
  expect(comparison.textContent).toContain('9:00 AM');
  expect(comparison.textContent).toContain('10:00 AM');
  expect(dialog.getByRole('img', { name: /^Current, 8:00 AM to 7:00 PM/ })).toBeTruthy();
  expect(dialog.getByRole('img', { name: /^Proposed, 8:00 AM to 7:00 PM/ })).toBeTruthy();
  expect(within(comparison).getByRole('row', { name: /Demo group/ }).textContent).toContain('+1 h');
  expect(within(comparison).getByRole('row', { name: /Practice tablet/ }).textContent).toContain('+2 h');
  expect(requests).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(requests.mock.calls[0]?.[1]?.body))).toMatchObject({
    expectedVersion: day.version, overrides: { meeting: { assignmentId: 'group', startTime: '10:00' } },
  });
  expect(update).not.toHaveBeenCalled();
  await user.clear(start);
  await user.type(start, '11');
  expect(dialog.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByRole('table', { name: 'Schedule comparison' });
  expect(JSON.parse(String(requests.mock.calls[1]?.[1]?.body))).toMatchObject({
    overrides: { meeting: { assignmentId: 'group', startTime: '11:00' } },
  });
  await user.click(dialog.getByRole('button', { name: 'Save changes' }));
  expect(JSON.parse(String(requests.mock.calls[2]?.[1]?.body))).toMatchObject({ expectedVersion: day.version, proposalId: 'proposal' });
  expect(update).toHaveBeenCalledWith(updated);
});

it('omits cancellations and separates recorded outcomes from doses that can still move', async () => {
  const dose = day.obligations[0]!;
  const { user } = setup(result, { ...day, obligations: [
    { ...dose, status: 'delayed' },
    { ...dose, id: 'cancelled', ordinal: 2, status: 'cancelled', currentPlannedAt: date + 'T06:00:00Z' },
    { ...dose, id: 'given', ordinal: 3, status: 'given', currentPlannedAt: null },
    { ...dose, id: 'missed', ordinal: 4, status: 'missed' },
    { ...dose, id: 'refused', ordinal: 5, status: 'refused', currentPlannedAt: null },
  ] });
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Move event' }), 'group');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  const table = within(await dialog.findByRole('table'));
  expect(table.queryByRole('row', { name: /Dose 2/ })).toBeNull();
  expect(table.getByRole('row', { name: /Dose 3.*Given/ })).toBeTruthy();
  expect(table.getByRole('row', { name: /Dose 4.*Missed/ })).toBeTruthy();
  expect(table.getByRole('row', { name: /Dose 5.*Refused/ })).toBeTruthy();
  expect(table.queryByText('No slot')).toBeNull();
  expect(dialog.getByText('Doses · 1 later')).toBeTruthy();
  expect(dialog.getAllByRole('img', { name: /8:00 AM to 7:00 PM, 2 timed doses.*0 without a planned slot/ })).toHaveLength(2);
});

it('shows conflicts and closes the draft without an apply request', async () => {
  const { user, requests } = setup({
    ...result, status: 'infeasible', assignments: [], unresolved: ['dose'],
    conflicts: [{ ruleId: 'meeting', message: 'That time overlaps an event.', obligationIds: ['dose'], medicationIds: [] }],
  });
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Try a change' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Pin dose' }), 'dose');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByText('That time overlaps an event.');
  expect(dialog.getByRole('row', { name: /Practice tablet.*8:30 AM.*Unresolved/ })).toBeTruthy();
  expect(dialog.getByRole('img', { name: /0 timed doses, 1 without a planned slot/ })).toBeTruthy();
  expect(dialog.queryByRole('button', { name: 'Save changes' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(requests).toHaveBeenCalledTimes(1);
});

it('aligns an earlier event on both spreads and compares unchanged slots by instant', async () => {
  const { user, refresh } = setup({
    ...result, assignments: [{ ...result.assignments[0]!, scheduledAt: date + 'T09:30:00+01:00' }],
  });
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Move event' }), 'group');
  const start = dialog.getByRole('spinbutton', { name: 'New event start hour' });
  await user.clear(start);
  await user.type(start, '7');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByRole('table');
  expect(dialog.getAllByRole('img', { name: /7:00 AM to 7:00 PM, 1 timed dose/ })).toHaveLength(2);
  expect(dialog.getByRole('row', { name: /Demo group.*−2 h/ })).toBeTruthy();
  expect(dialog.getByRole('row', { name: /Practice tablet.*No change/ })).toBeTruthy();
  refresh();
  expect(dialog.getByRole('alert').textContent).toContain('This day changed');
  expect(dialog.queryByRole('table')).toBeNull();
  expect(dialog.queryByRole('button', { name: 'Save changes' })).toBeNull();
});

it('keeps partial proposals and warnings visible without offering apply', async () => {
  const { user, requests } = setup({
    ...result, status: 'feasible', unresolved: ['dose'], assignments: [],
    warnings: [{ ruleId: 'meeting', message: 'Check the event.', obligationIds: [], medicationIds: [] }],
  });
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.click(dialog.getByRole('checkbox', { name: 'Plan from a chosen time' }));
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByRole('heading', { name: 'Schedule is incomplete' });
  // A resume time alone is still marked as a trial.
  expect(JSON.parse(String(requests.mock.calls[0]?.[1]?.body))).toMatchObject({ overrides: {} });
  expect(dialog.getByRole('list', { name: 'Schedule warnings' }).textContent).toContain('Check the event.');
  expect(dialog.getByRole('row', { name: /Plan from.*8:00 AM/ })).toBeTruthy();
  expect(dialog.queryByRole('button', { name: 'Save changes' })).toBeNull();
});

it('retries the reviewed proposal after a failed apply and retires it on conflict', async () => {
  const { user, requests, update } = setup();
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Pin dose' }), 'dose');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  const apply = await dialog.findByRole('button', { name: 'Save changes' });
  requests.mockResolvedValueOnce(Response.json({ message: 'Try again.' }, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ message: 'Day changed.' }, { status: 409 }));
  await user.click(apply);
  expect(dialog.getByRole('alert').textContent).toContain('Try again.');
  await user.click(apply);
  expect(requests.mock.calls[2]?.[1]?.body).toEqual(requests.mock.calls[1]?.[1]?.body);
  expect(dialog.queryByRole('button', { name: 'Save changes' })).toBeNull();
  expect(dialog.queryByRole('table')).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

it.each([
  ['08:30:30', '+1 h 59 min'],
  ['10:29:30', '+<1 min'],
  ['10:30:30', '−<1 min'],
])('compares a slot planned at %s in whole minutes', async (planned, change) => {
  const at = date + 'T' + planned + 'Z';
  const { user } = setup({ ...result, assignments: [{ ...result.assignments[0]!, previousAt: at }] },
    { ...day, obligations: [{ ...day.obligations[0]!, currentPlannedAt: at }] });
  await user.click(screen.getByRole('button', { name: 'Try a change' }));
  const dialog = within(screen.getByRole('dialog'));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Move event' }), 'group');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  const row = within(await dialog.findByRole('table')).getByRole('row', { name: /Practice tablet/ });
  expect(row.textContent).toContain(change);
});
