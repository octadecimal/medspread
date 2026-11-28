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

function setup(proposed: ScheduleProposal['result'] = result) {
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
  function TestReview() {
    return useScheduleReview({
      day, schedule, refresh: vi.fn(), review: vi.fn(), timingHref: '#timing-conflicts',
      archived: false, busy: false, onScheduleTab: true,
    }).notice;
  }
  render(<TestReview />);
  return { user, requests, update, updated };
}

it('compares the proposed changes without applying and sends only a reviewed proposal when asked to apply', async () => {
  const { user, requests, update, updated } = setup();
  await user.click(screen.getByRole('button', { name: 'Preview changes' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Preview schedule changes' }));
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
  expect(requests).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(requests.mock.calls[0]?.[1]?.body))).toMatchObject({
    expectedVersion: day.version, overrides: { meeting: { assignmentId: 'group', startTime: '10:00' } },
  });
  expect(update).not.toHaveBeenCalled();
  await user.clear(start);
  await user.type(start, '11');
  expect(dialog.queryByRole('button', { name: 'Apply changes' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByRole('table', { name: 'Schedule comparison' });
  expect(JSON.parse(String(requests.mock.calls[1]?.[1]?.body))).toMatchObject({
    overrides: { meeting: { assignmentId: 'group', startTime: '11:00' } },
  });
  await user.click(dialog.getByRole('button', { name: 'Apply changes' }));
  expect(JSON.parse(String(requests.mock.calls[2]?.[1]?.body))).toMatchObject({ expectedVersion: day.version, proposalId: 'proposal' });
  expect(update).toHaveBeenCalledWith(updated);
});

it('shows conflicts and closes the draft without an apply request', async () => {
  const { user, requests } = setup({
    ...result, status: 'infeasible', assignments: [], unresolved: ['dose'],
    conflicts: [{ ruleId: 'meeting', message: 'That time overlaps an event.', obligationIds: ['dose'], medicationIds: [] }],
  });
  await user.click(screen.getByRole('button', { name: 'Preview changes' }));
  const dialog = within(screen.getByRole('dialog', { name: 'Preview schedule changes' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Pin dose' }), 'dose');
  await user.click(dialog.getByRole('button', { name: 'Preview schedule' }));
  await dialog.findByText('That time overlaps an event.');
  expect(dialog.queryByRole('button', { name: 'Apply changes' })).toBeNull();
  await user.click(dialog.getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(requests).toHaveBeenCalledTimes(1);
});
