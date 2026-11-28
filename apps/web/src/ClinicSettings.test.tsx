import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { ClinicSettings } from './ClinicSettings';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(showDebug: boolean) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
    if (input === '/api/clinic-settings') {
      return Response.json({ timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } });
    }
    if (String(input).startsWith('/api/debug/seed-')) {
      return new Response(null, { status: 204 });
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><ClinicSettings showDebug={showDebug} showDebugNotifications={showDebug} onDatabaseReset={vi.fn()} /></MemoryRouter>);
  return fetch;
}

it('seeds the clinic and overnight handoff independently from Debug', async () => {
  const fetch = mount(true);
  const user = userEvent.setup();
  const debug = within(screen.getByRole('region', { name: 'Debug' }));
  const scenarios = within(debug.getByRole('group', { name: 'Demo scenarios' }));
  await user.click(scenarios.getByRole('button', { name: 'Seed demo clinic' }));
  expect((await debug.findByRole('status')).textContent).toBe('Demo clinic is ready for today.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-demo-clinic', { method: 'POST' });
  expect(fetch).not.toHaveBeenCalledWith('/api/debug/seed-overnight-handoff', { method: 'POST' });

  await user.click(scenarios.getByRole('button', { name: 'Seed overnight handoff' }));
  expect((await debug.findByRole('status')).textContent).toBe('Overnight handoff is ready.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-overnight-handoff', { method: 'POST' });
});

it('seeds Dylan Heyes directly from Patient seeds', async () => {
  const fetch = mount(true);
  const user = userEvent.setup();
  const group = within(screen.getByRole('group', { name: 'Patient seeds' }));
  expect(group.getByRole('button', { name: 'Seed patient' })).toBeTruthy();
  await user.click(group.getByRole('button', { name: 'Seed Dylan Heyes' }));
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-dylan-heyes', { method: 'POST' });
  await screen.findByText('Dylan Heyes is ready.');
  expect(fetch.mock.calls.map(([path]) => path)).not.toContain('/api/patients');
});

it('seeds Austin, Rob, and Chad together from Patient seeds', async () => {
  const fetch = mount(true);
  const user = userEvent.setup();
  const group = within(screen.getByRole('group', { name: 'Patient seeds' }));
  await user.click(group.getByRole('button', { name: 'Seed Austin, Rob, and Chad' }));
  await screen.findByText('Austin, Rob, and Chad are ready.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-austin-rob-chad', { method: 'POST' });
});

it('hides the seeds when Debug is unavailable', async () => {
  mount(false);
  await screen.findByRole('button', { name: 'Save clinic settings' });
  expect(screen.queryByRole('button', { name: 'Seed demo clinic' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed overnight handoff' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed Dylan Heyes' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed Austin, Rob, and Chad' })).toBeNull();
});
