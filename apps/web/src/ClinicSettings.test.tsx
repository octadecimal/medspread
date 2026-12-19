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

it('seeds the clinic dataset and catalog resources independently from Debug', async () => {
  const fetch = mount(true);
  const user = userEvent.setup();
  const debug = within(screen.getByRole('region', { name: 'Debug' }));
  const dataset = within(debug.getByRole('group', { name: 'Clinic dataset' }));
  await user.click(dataset.getByRole('button', { name: 'Seed clinic' }));
  expect((await debug.findByRole('status')).textContent).toBe('Clinic dataset is ready for today.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-clinic', { method: 'POST' });

  const catalog = within(debug.getByRole('group', { name: 'Catalog and staff' }));
  await user.click(catalog.getByRole('button', { name: 'Seed medications' }));
  expect((await debug.findByRole('status')).textContent).toBe('Medications seeded.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-medications', { method: 'POST' });

  await user.click(catalog.getByRole('button', { name: 'Seed events' }));
  expect((await debug.findByRole('status')).textContent).toBe('Events seeded.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-meetings', { method: 'POST' });

  await user.click(catalog.getByRole('button', { name: 'Seed staff' }));
  expect((await debug.findByRole('status')).textContent).toBe('Clinic staff accounts are ready.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-staff', { method: 'POST' });
});

it('hides the seeds when Debug is unavailable', async () => {
  mount(false);
  await screen.findByRole('button', { name: 'Save clinic settings' });
  expect(screen.queryByRole('button', { name: 'Seed clinic' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed medications' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed events' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Seed staff' })).toBeNull();
});
