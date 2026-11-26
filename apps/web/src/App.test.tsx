import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from './App';

const notice = 'Testing mode — future administrations allowed.';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps the API testing mode notice above the page content when switching tabs', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => String(path) === '/api/runtime-config'
    ? Response.json({ allowFutureAdministrations: true }) : Response.json([])));
  render(<App />);
  const banner = await screen.findByText(notice);
  const main = screen.getByRole('main');
  expect(banner.compareDocumentPosition(main) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(main.contains(banner)).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Drugs' }));
  expect(screen.getByText(notice)).toBe(banner);
});

it.each([
  ['disabled', () => Response.json({ allowFutureAdministrations: false })],
  ['unavailable', () => new Response(null, { status: 503 })],
] as const)('hides the testing mode notice when the API state is %s', async (_state, configResponse) => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => String(path) === '/api/runtime-config'
    ? configResponse() : Response.json([]));
  vi.stubGlobal('fetch', fetch);
  await act(async () => { render(<App />); });
  expect(fetch).toHaveBeenCalledWith('/api/runtime-config', expect.anything());
  expect(screen.queryByText(notice)).toBeNull();
});
