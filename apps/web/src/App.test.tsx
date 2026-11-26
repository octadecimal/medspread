import { MemoryRouter } from 'react-router';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';

const indicatorLabel = 'Development mode';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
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
