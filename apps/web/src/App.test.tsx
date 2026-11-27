import { MemoryRouter } from 'react-router';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';

const indicatorLabel = 'Development mode';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('runs the Settings debug actions and requires confirmation before resetting the database', async () => {
  let settings = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '19:00' } };
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (String(path)) {
      case '/api/runtime-config': return Response.json({ allowFutureAdministrations: true, debugTools: true });
      case '/api/clinic-settings': return Response.json(settings);
      case '/api/debug/database': if (options?.method === 'DELETE') {
        settings = { timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } };
      } break;
    }
    return new Response(null, { status: 204 });
  });
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const debug = within(await screen.findByRole('region', { name: 'Debug' }));
  const user = userEvent.setup();
  await user.click(debug.getByRole('button', { name: 'Seed medications' }));
  await debug.findByText('Medications seeded.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-medications', { method: 'POST' });
  await user.click(debug.getByRole('button', { name: 'Seed meetings' }));
  await debug.findByText('Meetings seeded.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-meetings', { method: 'POST' });
  await user.click(debug.getByRole('button', { name: 'Seed patient' }));
  await debug.findByText('Test patient and today’s day plan are ready.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-patient', { method: 'POST' });
  const drop = debug.getByRole('button', { name: 'Drop database' });
  await user.click(drop);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/settings/i));
  expect(fetch).not.toHaveBeenCalledWith('/api/debug/database', expect.anything());
  await user.click(drop);
  await debug.findByText('Database reset.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/database', { method: 'DELETE' });
  expect((await screen.findByLabelText<HTMLInputElement>('IANA timezone')).value).toBe('America/Los_Angeles');
});

it.each([[false, true], [true, false]])('hides Settings debug actions with DEV=%s and server mode=%s', async (dev, serverMode) => {
  vi.stubEnv('DEV', dev);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => String(path) === '/api/runtime-config'
    ? Response.json({ allowFutureAdministrations: true, debugTools: serverMode }) : Response.json(null)));
  await act(async () => { render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>); });
  expect(screen.queryByRole('region', { name: 'Debug' })).toBeNull();
});

it('keeps the development mode indicator in the header when switching tabs', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => String(path) === '/api/runtime-config'
    ? Response.json({ allowFutureAdministrations: true }) : Response.json([])));
  render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>);
  const header = within(screen.getByRole('banner'));
  const indicator = await header.findByText(indicatorLabel);
  expect(header.getByRole('status')).toBe(indicator);
  expect(indicator.getAttribute('title')).toBe('Future administrations allowed for testing');
  expect(screen.getByText(indicatorLabel)).toBe(indicator);
  await userEvent.click(screen.getByRole('link', { name: 'Medications' }));
  expect(header.getByText(indicatorLabel)).toBe(indicator);
  expect(screen.getByText(indicatorLabel)).toBe(indicator);
});

it.each([
  ['disabled', () => Response.json({ allowFutureAdministrations: false })],
  ['unavailable', () => new Response(null, { status: 503 })],
] as const)('hides the development mode indicator when the API state is %s', async (_state, configResponse) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => String(path) === '/api/runtime-config'
    ? configResponse() : Response.json([]));
  vi.stubGlobal('fetch', fetch);
  await act(async () => { render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>); });
  expect(fetch).toHaveBeenCalledWith('/api/runtime-config', expect.anything());
  expect(screen.queryByText(indicatorLabel)).toBeNull();
});
