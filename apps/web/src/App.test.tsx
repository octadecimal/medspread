import { MemoryRouter, useLocation } from 'react-router';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import { useStaffClinic } from './clinic-resource';
import { App } from './App';
import { apiRequest } from './api';
import { stubSignedInFetch } from './staff-test-fetch';

const staff = { name: 'Avery Brooks', username: 'avery.brooks', role: 'staff', jobTitle: 'Care coordinator' };
const patient = { name: 'Alex Example', username: 'alex-example', role: 'patient' };
const developmentServer = vi.hoisted(() => ({ choose: vi.fn(async () => {}) }));

vi.mock('@capacitor/core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...core,
    registerPlugin: (name: string) => name === 'DevelopmentServer' ? developmentServer : core.registerPlugin(name),
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('defaults to staff and signs a patient into only their own day', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-24T18:00:00Z'));
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (String(path)) {
      case '/api/auth/session': return Response.json(null);
      case '/api/auth/accounts': return Response.json([
        { name: 'Zoe Example', username: 'zoe-example', role: 'patient' }, patient, staff,
      ]);
      case '/api/auth/login': {
        expect(JSON.parse(String(options?.body))).toEqual({ username: patient.username, password: 'test' });
        return Response.json(patient);
      }
      case '/api/auth/logout': return new Response(null, { status: 204 });
      case '/api/me/day': return Response.json({
        date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'approved',
        items: [
          { kind: 'medication', id: 'past', name: 'Morning medication', scheduledAt: '2026-11-24T17:00:00Z',
            status: 'pending', strengthForm: '', doseInstructions: '', occurredAt: null },
          { kind: 'medication', id: 'given', name: 'Recorded medication', scheduledAt: '2026-11-24T19:00:00Z',
            status: 'given', strengthForm: '', doseInstructions: '', occurredAt: '2026-11-24T17:30:00Z' },
          { kind: 'meeting', id: 'meeting', name: 'Care meeting', scheduledAt: '2026-11-24T20:00:00Z', durationMinutes: 60 },
        ],
      });
      default: return new Response(null, { status: 403 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><App /></MemoryRouter>);
  const account = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Account' });
  expect(document.documentElement.dataset.textSize).toBe('small');
  expect(account.value).toBe(staff.username);
  expect(within(account).getAllByRole<HTMLOptionElement>('option').map(({ textContent, value }) => [textContent, value])).toEqual([
    ['[Care coordinator] Avery Brooks', 'avery.brooks'],
    ['[Patient] Alex Example', 'alex-example'],
    ['[Patient] Zoe Example', 'zoe-example'],
  ]);
  const user = userEvent.setup();
  await user.selectOptions(account, patient.username);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'My Day' });
  expect(document.documentElement.dataset.textSize).toBe('medium');
  const next = within(await screen.findByRole('region', { name: 'Next Event' }));
  expect(next.getByText('Care meeting')).toBeTruthy();
  expect(next.getByText(/12:00 PM/)).toBeTruthy();
  const schedule = within(screen.getByRole('region', { name: 'Today’s schedule' }));
  const morning = within(schedule.getByRole('listitem', { name: 'Morning medication' }));
  expect(morning.getByText('9:00 AM')).toBeTruthy();
  expect(morning.getByText('Not recorded yet — check in with staff')).toBeTruthy();
  expect(schedule.queryByText('Scheduled')).toBeNull();
  expect(schedule.queryByRole('button')).toBeNull();
  const given = within(schedule.getByRole('listitem', { name: 'Recorded medication' }));
  expect(given.getByText('9:30 AM').closest('.status-tag')?.textContent).toBe('Given at 9:30 AM');
  expect(given.getByText('11:00 AM')).toBeTruthy();
  expect(screen.queryByRole('navigation', { name: 'Main navigation' })).toBeNull();
  expect(fetch.mock.calls.map(([path]) => path)).not.toContain('/api/clinic-settings');
  await user.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('region', { name: 'Next Event' });
  expect(fetch.mock.calls.filter(([path]) => path === '/api/me/day')).toHaveLength(2);
  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await screen.findByRole('combobox', { name: 'Account' });
  expect(document.documentElement.dataset.textSize).toBe('small');
  expect(screen.queryByRole('heading', { name: 'My Day' })).toBeNull();
});

it('opens the requested staff inbox after login and offers the Today overview and back-office pages', async () => {
  const settings = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '19:00' } };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return Response.json(null);
      case '/api/auth/accounts': return Response.json([staff]);
      case '/api/auth/login': return Response.json(staff);
      case '/api/runtime-config': return Response.json({});
      case '/api/clinic-settings': return Response.json(settings);
      case '/api/patients':
      case '/api/staff/requests/all':
      case '/api/staff/requests': return Response.json([]);
      default: return new Response(null, { status: 404 });
    }
  }));
  render(<MemoryRouter initialEntries={['/staff/requests']}><App /></MemoryRouter>);
  const user = userEvent.setup();
  await screen.findByRole('option', { name: '[Care coordinator] Avery Brooks' });
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Requests', level: 1 });
  const nav = within(screen.getByRole('navigation', { name: 'Main navigation' }));
  expect(nav.getByRole('link', { name: 'Requests' }).getAttribute('aria-current')).toBe('page');
  await user.click(screen.getByRole('link', { name: 'medspread' }));
  await screen.findByRole('heading', { name: 'Today', level: 1 });
  await screen.findByText('No active patients.');
  await screen.findByText('No open requests.');
  await user.click(nav.getByRole('link', { name: 'Settings' }));
  await screen.findByRole('heading', { name: 'Clinic settings' });
});

it('leaves the development picker unavailable when the server disables it', async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => String(path) === '/api/auth/session'
    ? Response.json(null) : new Response(null, { status: 404 })));
  render(<MemoryRouter><App /></MemoryRouter>);
  await screen.findByText('Sign-in is unavailable.');
  expect(screen.queryByRole('combobox', { name: 'Account' })).toBeNull();
});

it.each(['web', 'android'])('signs in with typed credentials over HTTPS on %s without reading the account list', async (platform) => {
  vi.stubGlobal('location', new URL('https://medspread.example.com/'));
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue(platform);
  vi.spyOn(Capacitor, 'isPluginAvailable').mockImplementation((name) => platform === 'android' && name === 'DevelopmentServer');
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return Response.json(null);
      case '/api/auth/login': return Response.json(patient);
      case '/api/me/day': return Response.json({ date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
      default: return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter><App /></MemoryRouter>);
  const username = await screen.findByRole('textbox', { name: 'Username' });
  const password = screen.getByLabelText<HTMLInputElement>('Password');
  expect(password.type).toBe('password');
  const changeServer = screen.queryByRole('button', { name: 'Change server' });
  if (platform === 'android') {
    expect(screen.getByText('Cloud')).toBeTruthy();
    expect(changeServer).toBeTruthy();
  } else {
    expect(changeServer).toBeNull();
  }
  const user = userEvent.setup();
  await user.type(username, patient.username);
  await user.type(password, 'Demo passphrase!');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'My Day' });
  const login = fetch.mock.calls.find(([path]) => path === '/api/auth/login');
  expect(JSON.parse(String(login?.[1]?.body))).toEqual({ username: patient.username, password: 'Demo passphrase!' });
  expect(fetch.mock.calls.map(([path]) => path)).not.toContain('/api/auth/accounts');
});

it.each(['/api/auth/session', '/api/auth/accounts'])('offers the Android server switch when %s is offline', async (offline) => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  vi.spyOn(Capacitor, 'isPluginAvailable').mockImplementation((name) => name === 'DevelopmentServer');
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
    if (path === offline) throw new TypeError('Failed to fetch');
    return Response.json(null);
  }));
  render(<MemoryRouter><App /></MemoryRouter>);
  await screen.findByRole('alert');
  expect(screen.getByText('Local (USB)')).toBeTruthy();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Change server' }));
  expect(developmentServer.choose).toHaveBeenCalled();
});

it('hides the server switch in a fixed-origin Android build', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) =>
    Response.json(path === '/api/auth/accounts' ? [staff] : null)));
  render(<MemoryRouter><App /></MemoryRouter>);
  await screen.findByRole('combobox', { name: 'Account' });
  expect(screen.queryByRole('button', { name: 'Change server' })).toBeNull();
});

it('does not submit a cached Android device token from a switchable build', async () => {
  vi.spyOn(Capacitor, 'getPlatform').mockReturnValue('android');
  vi.spyOn(Capacitor, 'isPluginAvailable').mockImplementation((name) => name === 'DevelopmentServer');
  localStorage.setItem('medspread:notification-device', 'an-existing-device-token');
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/auth/accounts') return Response.json([patient]);
    return Response.json(null);
  });
  vi.stubGlobal('fetch', fetch);
  try {
    render(<MemoryRouter><App /></MemoryRouter>);
    await screen.findByRole('combobox', { name: 'Account' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Sign in' }));
    const login = fetch.mock.calls.find(([path]) => path === '/api/auth/login');
    expect(JSON.parse(String(login?.[1]?.body))).toEqual({ username: patient.username, password: 'test' });
  } finally {
    localStorage.removeItem('medspread:notification-device');
  }
});

it.each(['session', 'accounts', 'login'])('allows retry after an unresponsive %s request', async (request) => {
  vi.useFakeTimers();
  let connected = false;
  let stalledSignal: AbortSignal | null | undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    if (path === '/api/auth/' + request && !connected) {
      stalledSignal = options?.signal;
      return new Promise<Response>((_, reject) => stalledSignal?.addEventListener('abort', () => reject(stalledSignal?.reason), { once: true }));
    }
    switch (path) {
      case '/api/auth/session': return Response.json(null);
      case '/api/auth/accounts': return Response.json([patient]);
      case '/api/auth/login': return Response.json(patient);
      default: return Response.json({ date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'unavailable', items: [] });
    }
  });
  vi.stubGlobal('fetch', fetch);
  await act(async () => { render(<MemoryRouter><App /></MemoryRouter>); });
  if (request === 'login') {
    const signIn = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' });
    fireEvent.click(signIn);
    expect(signIn.disabled).toBe(true);
  }

  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByRole('alert').textContent).toMatch(/check your connection and try again/i);
  expect(stalledSignal?.aborted).toBe(true);
  const retry = screen.getByRole<HTMLButtonElement>('button', { name: request === 'login' ? 'Sign in' : 'Retry' });
  expect(retry.disabled).toBe(false);

  connected = true;
  await act(async () => { fireEvent.click(retry); });
  expect(screen.queryByRole('alert')).toBeNull();
  if (request === 'login') expect(screen.getByRole('heading', { name: 'My Day' })).toBeTruthy();
  else expect(screen.getByRole('combobox', { name: 'Account' })).toBeTruthy();
});

it.each(['rejected', 'stalled'])('verifies the account before resuming requests after a %s logout', async (failure) => {
  vi.useFakeTimers();
  let confirmAccount!: (response: Response) => void;
  const verify = new Promise<Response>((resolve) => { confirmAccount = resolve; });
  let checks = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (path) {
      case '/api/auth/session': return ++checks === 1 ? Response.json(patient) : verify;
      case '/api/auth/logout':
        if (failure === 'rejected') throw new TypeError('Lost logout response');
        return new Promise<Response>((_, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      case '/api/me/requests/all': return Response.json([]);
      default: return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  await act(async () => { render(<MemoryRouter initialEntries={['/requests']}><App /></MemoryRouter>); });
  fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
  const protectedRead = apiRequest('/me/requests/all').catch((error: unknown) => error);
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.getByText('Checking sign-in…')).toBeTruthy();
  expect(fetch.mock.calls.filter(([path]) => path === '/api/me/requests/all')).toHaveLength(1);
  await act(async () => confirmAccount(Response.json(patient)));
  expect(await protectedRead).toEqual([]);
  expect(screen.getByRole('alert')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
});

it('ignores a session response started before confirmed logout', async () => {
  let confirmLogout!: (response: Response) => void;
  const logout = new Promise<Response>((resolve) => { confirmLogout = resolve; });
  let resolveStaleAccount!: (response: Response) => void;
  const staleAccount = new Promise<Response>((resolve) => { resolveStaleAccount = resolve; });
  let sessions = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    if (path === '/api/auth/session') return ++sessions === 1 ? Response.json(patient) : staleAccount;
    if (path === '/api/auth/logout') return logout;
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/requests']}><App /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
  fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' }));
  expect(sessions).toBe(2);
  await act(async () => confirmLogout(new Response(null, { status: 204 })));
  await act(async () => resolveStaleAccount(Response.json(patient)));
  expect(screen.getByRole('heading', { name: 'Sign in' })).toBeTruthy();
  expect(sessions).toBe(2);
});

it.each(['signed out in another tab', 'expired while refreshing'])('returns to sign-in when a session %s', async (cause) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-24T18:00:00Z'));
  let active = true;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
    switch (String(path)) {
      case '/api/auth/session': return Response.json(active ? patient : null);
      case '/api/auth/accounts': return Response.json([staff, patient]);
      case '/api/me/day': return active
        ? Response.json({ date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'unavailable', items: [] })
        : new Response(null, { status: 401 });
      default: return new Response(null, { status: 404 });
    }
  }));
  render(<MemoryRouter><App /></MemoryRouter>);
  await screen.findByText('Your schedule is not available yet.');
  active = false;
  if (cause === 'signed out in another tab') {
    fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' }));
  } else {
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  }
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(screen.queryByRole('heading', { name: 'My Day' })).toBeNull();
});

it.each([false, true])('quarantines patient drafts during a cross-tab account check (same account=%s)', async (sameAccount) => {
  let resolveCheck!: (response: Response) => void;
  const check = new Promise<Response>((resolve) => { resolveCheck = resolve; });
  let resolveHistory!: (response: Response) => void;
  const history = new Promise<Response>((resolve) => { resolveHistory = resolve; });
  const recipient = { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' };
  let checks = 0;
  let historyReads = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path) => {
    switch (path) {
      case '/api/auth/session': return ++checks === 1 ? Response.json(patient) : check;
      case '/api/me/request-recipients': return Response.json([recipient]);
      case '/api/me/requests/all': return ++historyReads === 1 ? history : Response.json([]);
      default: return new Response(null, { status: 404 });
    }
  });
  vi.stubGlobal('fetch', fetch);
  render(<MemoryRouter initialEntries={['/requests']}><App /></MemoryRouter>);
  await userEvent.click(await screen.findByRole('button', { name: 'Message staff' }));
  await userEvent.selectOptions(await screen.findByRole('combobox', { name: 'Staff member' }), recipient.id);
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  await userEvent.type(draft, 'Keep my unsent request');
  fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' }));
  expect(screen.getByText('Checking sign-in…')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  expect(draft.isConnected).toBe(true);
  const message = 'History from an unverified account';
  await act(async () => resolveHistory(Response.json([{ id: 'old', recipient, status: 'sent', message, createdAt: '2026-11-27T12:00:00Z' }])));
  expect(screen.queryByText(message)).toBeNull();
  await act(async () => resolveCheck(Response.json(sameAccount ? patient : { ...patient, username: 'other-patient' })));
  expect(historyReads).toBe(2);
  expect(screen.queryByText(message)).toBeNull();
  if (sameAccount) {
    expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
    expect(draft.value).toBe('Keep my unsent request');
  } else {
    expect(draft.isConnected).toBe(false);
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull();
  }
});

it('keeps a stale clinic settings draft visible until staff reload saved settings', async () => {
  const original = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '19:00' } };
  const latest = { ...original, timezone: 'America/Los_Angeles' };
  let serverSettings = original;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    if (String(path) !== '/api/clinic-settings') return Response.json(null);
    if (options?.method !== 'PUT') return Response.json(serverSettings);
    serverSettings = latest;
    return Response.json({ code: 'record-changed', message: 'This record has changed.' }, { status: 409 });
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const timezone = await screen.findByLabelText<HTMLInputElement>('IANA timezone');
  const user = userEvent.setup();
  await user.clear(timezone);
  await user.type(timezone, 'America/Phoenix');
  await user.click(screen.getByRole('button', { name: 'Save clinic settings' }));
  await screen.findByRole('alert');
  expect(timezone.value).toBe('America/Phoenix');
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save clinic settings' }).disabled).toBe(true);
  const request = fetch.mock.calls.find(([, options]) => options?.method === 'PUT');
  expect(JSON.parse(request?.[1]?.body as string).expected).toEqual(original);
  await user.click(screen.getByRole('button', { name: 'Discard draft and reload' }));
  expect((await screen.findByLabelText<HTMLInputElement>('IANA timezone')).value).toBe(latest.timezone);
});

it('runs the Settings debug actions and signs staff out after a confirmed reset', async () => {
  const settings = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '19:00' } };
  let account: typeof staff | null = staff;
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    switch (String(path)) {
      case '/api/auth/session': return Response.json(account);
      case '/api/auth/accounts': return Response.json([staff]);
      case '/api/auth/login':
        account = staff;
        return Response.json(account);
      case '/api/runtime-config': return Response.json({ allowFutureAdministrations: true, debugTools: true, hostedDebug: false });
      case '/api/clinic-settings': return Response.json(settings);
      case '/api/staff/requests': return Response.json([]);
      case '/api/debug/database': if (options?.method === 'DELETE') {
        account = null;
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
  await user.click(debug.getByRole('button', { name: 'Seed events' }));
  await debug.findByText('Events seeded.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-meetings', { method: 'POST' });
  await user.click(debug.getByRole('button', { name: 'Seed clinic' }));
  await debug.findByText('Clinic dataset is ready for today.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-clinic', { method: 'POST' });
  await user.click(debug.getByRole('button', { name: 'Seed staff' }));
  await debug.findByText('Clinic staff accounts are ready.');
  expect(fetch).toHaveBeenCalledWith('/api/debug/seed-staff', { method: 'POST' });
  const drop = debug.getByRole('button', { name: 'Drop database' });
  await user.click(drop);
  expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/settings/i));
  expect(fetch).not.toHaveBeenCalledWith('/api/debug/database', expect.anything());
  await user.click(drop);
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(fetch).toHaveBeenCalledWith('/api/debug/database', { method: 'DELETE' });
  await screen.findByRole('option', { name: '[Care coordinator] Avery Brooks' });
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Clinic settings' });
});

it('offers six job titles when adding staff and displays existing free-text titles', async () => {
  const existing = { id: 'existing', name: 'Avery Brooks', username: 'avery.brooks', jobTitle: 'Care coordinator' };
  const fetch = vi.fn<typeof globalThis.fetch>(async (path, options) => {
    if (path !== '/api/staff') return Response.json({});
    if (options?.method === 'POST') {
      return Response.json({ id: 'new', name: 'Morgan Bell', username: 'morgan.bell', jobTitle: 'Case Manager' }, { status: 201 });
    }
    return Response.json([existing]);
  });
  stubSignedInFetch(fetch);
  render(<MemoryRouter initialEntries={['/settings/staff']}><App /></MemoryRouter>);
  await screen.findByText('Care coordinator');
  const jobTitle = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Job title' });
  expect(within(jobTitle).getAllByRole<HTMLOptionElement>('option').filter(({ value }) => value)
    .map(({ value }) => value)).toEqual(['Doctor', 'Nurse', 'Tech', 'Therapist', 'Kitchen', 'Case Manager']);
  const user = userEvent.setup();
  await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Morgan Bell');
  await user.selectOptions(jobTitle, 'Case Manager');
  await user.click(screen.getByRole('button', { name: 'Add staff member' }));
  await screen.findByText('Staff member added.');
  const submission = fetch.mock.calls.find(([path, options]) => path === '/api/staff' && options?.method === 'POST');
  expect(JSON.parse(String(submission?.[1]?.body))).toEqual({ name: 'Morgan Bell', jobTitle: 'Case Manager', idempotencyKey: expect.any(String) });
});

it.each([[true, false], [false, true]])('hides Settings debug actions with DEV=%s and local debug=%s', async (dev, serverMode) => {
  vi.stubEnv('DEV', dev);
  stubSignedInFetch(vi.fn<typeof fetch>(async (path) => String(path) === '/api/runtime-config'
    ? Response.json({ allowFutureAdministrations: true, debugTools: serverMode, hostedDebug: false }) : Response.json(null)));
  await act(async () => { render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>); });
  expect(screen.queryByRole('region', { name: 'Debug' })).toBeNull();
});

it.each([false, true])('shows hosted admin test push tools with database debug enabled=%s', async (debugTools) => {
  vi.stubEnv('DEV', false);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json({ ...staff, username: 'admin' });
    if (path === '/api/runtime-config') {
      return Response.json({ allowFutureAdministrations: false, debugTools, hostedDebug: debugTools });
    }
    return Response.json(null);
  }));
  await act(async () => { render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>); });
  expect(screen.getByText('Test push notifications')).toBeTruthy();
  expect(!!screen.queryByRole('region', { name: 'Debug' })).toBe(debugTools);
});

it('omits Development mode from the staff header even when testing mode is enabled', async () => {
  stubSignedInFetch(vi.fn<typeof fetch>(async (path) => String(path) === '/api/runtime-config'
    ? Response.json({ allowFutureAdministrations: true }) : Response.json([])));
  await act(async () => { render(<MemoryRouter initialEntries={['/patients']}><App /></MemoryRouter>); });
  expect(within(screen.getByRole('banner')).queryByText('Development mode')).toBeNull();
});

it.each([patient, staff])('lets a signed-in $role change their own password from Settings', async (account) => {
  const change = vi.fn();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(account);
    if (path === '/api/auth/password') {
      change(options?.method, JSON.parse(String(options?.body)));
      return new Response(null, { status: 204 });
    }
    return Response.json(null);
  }));
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const section = within(await screen.findByRole('region', { name: 'Change password' }));
  const current = section.getByLabelText<HTMLInputElement>('Current password');
  const replacement = section.getByLabelText<HTMLInputElement>('New password');
  const confirm = section.getByLabelText<HTMLInputElement>('Confirm new password');
  const user = userEvent.setup();
  await user.type(current, 'old-password');
  await user.type(replacement, 'new-password');
  await user.type(confirm, 'wrong-password');
  const submit = section.getByRole('button', { name: 'Change password' });
  await user.click(submit);
  expect((await section.findByRole('alert')).textContent).toContain('Passwords do not match.');
  expect(change).not.toHaveBeenCalled();
  await user.clear(confirm);
  await user.type(confirm, 'new-password');
  await user.click(submit);
  expect((await section.findByRole('status')).textContent).toContain('Password changed.');
  expect(change).toHaveBeenCalledExactlyOnceWith('PUT', { currentPassword: 'old-password', newPassword: 'new-password' });
  expect([current.value, replacement.value, confirm.value]).toEqual(['', '', '']);
  expect(screen.queryByRole('region', { name: 'Reset an account password' })).toBeNull();
});

it('lets the admin select an account and reset its password from Settings', async () => {
  const reset = vi.fn();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json({ role: 'staff', username: 'admin', name: 'Admin', jobTitle: 'Administrator' });
    if (path === '/api/auth/password/accounts') return Response.json([staff, patient]);
    if (path === '/api/auth/password/reset') {
      reset(options?.method, JSON.parse(String(options?.body)));
      return new Response(null, { status: 204 });
    }
    return Response.json(null);
  }));
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const section = within(await screen.findByRole('region', { name: 'Reset an account password' }));
  const account = await section.findByRole('combobox', { name: 'Account' });
  const user = userEvent.setup();
  await user.selectOptions(account, patient.username);
  await user.type(section.getByLabelText('New password'), 'reset-password');
  await user.type(section.getByLabelText('Confirm new password'), 'reset-password');
  await user.click(section.getByRole('button', { name: 'Reset password' }));
  expect((await section.findByRole('status')).textContent).toContain('Password reset.');
  expect(reset).toHaveBeenCalledExactlyOnceWith('PUT', { username: patient.username, newPassword: 'reset-password' });
});

it('requires the saved staff password in the local account picker', async () => {
  const login = vi.fn();
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/auth/session') return Response.json(null);
    if (path === '/api/auth/accounts') return Response.json([{ ...staff, requiresPassword: true }]);
    if (path === '/api/auth/login') {
      login(JSON.parse(String(options?.body)));
      return Response.json(staff);
    }
    return Response.json(null);
  }));
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const password = await screen.findByLabelText('Password');
  const submit = screen.getByRole<HTMLButtonElement>('button', { name: 'Sign in' });
  expect(submit.disabled).toBe(true);
  const user = userEvent.setup();
  await user.type(password, 'staff-password');
  await user.click(submit);
  await screen.findByRole('heading', { name: 'Clinic settings' });
  expect(login).toHaveBeenCalledExactlyOnceWith({ username: staff.username, password: 'staff-password' });
});

it.each([
  { route: 'patient-requests', account: patient, expected: '/requests' },
  { route: 'staff-requests', account: staff, expected: '/staff/requests' },
  { route: 'staff-requests', account: patient, expected: '/' },
])('handles a signed-out $route notification after a $account.role signs in', async ({ route, account, expected }) => {
  const originalUrl = location.href;
  history.replaceState(null, '', '/#medspread-notification&route=' + route);
  try {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
      switch (path) {
        case '/api/auth/accounts': return Response.json([staff, patient]);
        case '/api/auth/login': return Response.json(account);
        case '/api/me/day': return Response.json({ date: '2026-11-24', timezone: 'UTC', scheduleStatus: 'unavailable', items: [] });
        case '/api/me/requests/all':
        case '/api/staff/requests/all': return Response.json([]);
        default: return Response.json(null);
      }
    }));
    render(<MemoryRouter><App /></MemoryRouter>);
    const picker = await screen.findByRole('combobox', { name: 'Account' });
    const user = userEvent.setup();
    await user.selectOptions(picker, account.username);
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await screen.findByRole('heading', { name: expected === '/' ? 'My Day' : 'Requests', level: 1 });
    const navigation = within(screen.getByRole('navigation', { name: account.role === 'staff' ? 'Main navigation' : 'Patient navigation' }));
    expect(navigation.getByRole('link', { name: expected === '/' ? 'My Day' : 'Requests' }).getAttribute('aria-current'))
      .toBe('page');
    expect(location.hash).toBe('');
  } finally {
    history.replaceState(null, '', originalUrl);
  }
});

it('signs directly into the seeded demo staff and patient accounts from the Sign in card', async () => {
  const demoStaff = { username: 'demo', name: 'Demo Staff', role: 'staff' as const, jobTitle: 'Doctor' };
  const demoPatient = { username: 'demo.patient', name: 'Demo Patient', role: 'patient' as const };
  let account: typeof demoStaff | typeof demoPatient | null = null;
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, options) => {
    const path = String(input);
    switch (path) {
      case '/api/auth/session': return Response.json(account);
      case '/api/auth/accounts': return Response.json([demoStaff, demoPatient]);
      case '/api/auth/login': {
        const body = JSON.parse(String(options?.body)) as { username: string; password: string };
        account = body.username === 'demo' ? demoStaff : demoPatient;
        return Response.json(account);
      }
      case '/api/auth/logout':
        account = null;
        return new Response(null, { status: 204 });
      case '/api/runtime-config': return Response.json({ allowFutureAdministrations: false, debugTools: false, hostedDebug: false });
      case '/api/clinic-settings': return Response.json({ timezone: 'America/Los_Angeles', medicationWindow: { start: '06:00', end: '22:00' } });
      case '/api/me/day': return Response.json({ date: '2026-11-24', timezone: 'America/Los_Angeles', scheduleStatus: 'approved', items: [] });
      case '/api/me/notifications/preferences': return Response.json({ doseReminders: true, windowClosingReminders: true, groupReminders: true });
      case '/api/patients': return Response.json([]);
      case '/api/staff/requests':
      case '/api/staff/requests/all':
      case '/api/staff/handoff/corrections': return Response.json([]);
    }
    return Response.json([]);
  });
  vi.stubGlobal('fetch', fetch);
  const user = userEvent.setup();
  render(<MemoryRouter><App /></MemoryRouter>);

  await user.click(await screen.findByRole('button', { name: 'Login as Demo Staff' }));
  await screen.findByRole('heading', { name: 'Today' });
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ username: 'demo', password: 'demo' }),
  }));

  await user.click(screen.getByRole('button', { name: 'Sign out' }));
  await user.click(await screen.findByRole('button', { name: 'Login as Demo Patient' }));
  await screen.findByRole('heading', { name: 'My Day' });
  expect(fetch).toHaveBeenCalledWith('/api/auth/login', expect.objectContaining({
    method: 'POST', body: JSON.stringify({ username: 'demo.patient', password: 'demo' }),
  }));
});

it('shares the assigned stream, hides failed indicators and discards them on an account switch', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-24T18:12:00Z'));
  const streams: Stream[] = [];
  class Stream extends EventTarget {
    static CLOSED = 2;
    readyState = 1;
    close = vi.fn();
    constructor(readonly url: string) { super(); streams.push(this); }
  }
  vi.stubGlobal('EventSource', Stream);
  let account: typeof staff | typeof patient = staff;
  let count = 5;
  let failed = false;
  let held: Promise<void> | undefined;
  let release!: () => void;
  const hold = () => { held = new Promise<void>((resolve) => { release = resolve; }); };
  const request = vi.fn<typeof fetch>(async (path) => {
    if (path === '/api/auth/session') return Response.json(account);
    if (held && (path === '/api/clinic-settings' || path === '/api/staff/requests')) await held;
    if (path === '/api/clinic-settings') return failed ? new Response(null, { status: 503 }) : Response.json({ timezone: 'UTC' });
    if (path === '/api/staff/requests') return failed ? new Response(null, { status: 503 }) : Response.json(
      Array.from({ length: count + 1 }, (_, i) => ({ id: String(i), patientName: 'A', message: 'message',
        recipient: { name: 'Staff' }, createdAt: '2026-11-24T12:00:00Z', status: i === count ? 'completed' : 'sent' })));
    return Response.json([]);
  });
  vi.stubGlobal('fetch', request);
  render(<MemoryRouter><App /></MemoryRouter>);
  const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
  expect(nav.getAllByRole('link')[0]).toBe(nav.getByRole('link', { name: 'Today' }));
  const requests = nav.getByRole('link', { name: 'Requests' });
  const description = () => document.getElementById(requests.getAttribute('aria-describedby') ?? '')?.textContent;
  expect(streams.map(({ url }) => url)).toEqual(['/api/staff/requests/events']);
  await act(async () => { streams[0]!.dispatchEvent(new Event('open')); });
  expect(description()).toContain('5 requests');
  expect(screen.getByLabelText('Clinic time · 6:12 PM · UTC')).toBeTruthy();
  for (const url of ['/api/staff/requests', '/api/clinic-settings']) {
    expect(request.mock.calls.filter(([path]) => path === url)).toHaveLength(1);
  }
  hold();
  await act(async () => { streams[0]!.dispatchEvent(new Event('changed')); });
  expect(description()).toContain('5 requests');
  await act(async () => { streams[0]!.dispatchEvent(new Event('error')); });
  await act(async () => { release(); });
  expect(description()).toBeUndefined();
  hold();
  await act(async () => { streams[0]!.dispatchEvent(new Event('open')); });
  expect(description()).toBeUndefined();
  await act(async () => { release(); });
  expect(description()).toContain('5 requests');
  count = 1;
  await act(async () => { streams[0]!.dispatchEvent(new Event('changed')); });
  expect(description()).toContain('1 request');
  await userEvent.setup().click(nav.getByRole('link', { name: 'Medications' }));
  expect(streams).toHaveLength(1);
  await act(async () => { window.dispatchEvent(new Event('offline')); });
  expect(description()).toBeUndefined();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  hold();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(description()).toBeUndefined();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  await act(async () => { release(); });
  expect(description()).toContain('1 request');
  expect(screen.getByLabelText('Clinic time · 6:12 PM · UTC')).toBeTruthy();
  failed = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(description()).toBeUndefined();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  failed = false;
  hold();
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(description()).toBeUndefined();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  await act(async () => { release(); });
  expect(description()).toContain('1 request');
  expect(screen.getByLabelText('Clinic time · 6:12 PM · UTC')).toBeTruthy();
  account = patient;
  await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'changed' })); });
  expect(streams[0]!.close).toHaveBeenCalledOnce();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  request.mockClear();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(request.mock.calls.some(([path]) => /staff|clinic-settings/.test(String(path)))).toBe(false);
});

it('reflects a saved timezone even when an older header refresh resolves last', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-24T18:12:00Z'));
  const settings = { timezone: 'UTC', medicationWindow: { start: '07:00', end: '19:00' } };
  let resolve!: (response: Response) => void;
  const stale = new Promise<Response>((done) => { resolve = done; });
  let reads = 0;
  stubSignedInFetch(async (path, options) => {
    if (path !== '/api/clinic-settings') return Response.json(null);
    if (options?.method === 'PUT') return Response.json({ ...settings, timezone: 'America/Phoenix' });
    return ++reads === 1 ? Response.json(settings) : stale;
  });
  render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>);
  const input = await screen.findByLabelText('IANA timezone');
  expect(reads).toBe(1);
  expect(screen.getByLabelText('Clinic time · 6:12 PM · UTC')).toBeTruthy();
  await act(async () => { window.dispatchEvent(new Event('online')); });
  expect(reads).toBe(2);
  fireEvent.change(input, { target: { value: 'America/Phoenix' } });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Save clinic settings' }));
  await act(async () => { resolve(Response.json(settings)); });
  expect(screen.getByLabelText('Clinic time · 11:12 AM · America/Phoenix')).toBeTruthy();
});

it('preserves Today’s 90-second read deadline when the clinic clock refreshes on focus', async () => {
  vi.useFakeTimers();
  let slow = false;
  let signal: AbortSignal | null | undefined;
  let reads = 0;
  stubSignedInFetch(async (path, options) => {
    if (path !== '/api/clinic-settings') return Response.json([]);
    reads++;
    if (!slow) return Response.json({ timezone: 'UTC' });
    signal = options?.signal;
    return new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(signal?.reason)));
  });
  await act(async () => { render(<MemoryRouter><App /></MemoryRouter>); });
  expect(screen.getByText('No active patients.')).toBeTruthy();
  slow = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(reads).toBe(2);
  expect(screen.getByLabelText(/^Clinic time/)).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  expect(signal?.aborted).toBe(false);
  await act(() => vi.advanceTimersByTimeAsync(80_000));
  expect(signal?.aborted).toBe(true);
  expect(screen.getByRole('alert').textContent).toContain('Use Refresh to retry.');
});

it('keeps successful indicators visible during Today refresh and navigation without duplicate reads', async () => {
  let release!: () => void;
  let held: Promise<void> | undefined;
  const request = vi.fn<typeof fetch>(async (path) => {
    if (held && (path === '/api/clinic-settings' || path === '/api/staff/requests')) await held;
    if (path === '/api/clinic-settings') return Response.json({ timezone: 'UTC' });
    if (path === '/api/staff/requests') return Response.json([{ id: '1', patientName: 'A', message: 'message',
      recipient: { name: 'Staff' }, createdAt: '2026-11-24T12:00:00Z', status: 'sent' }]);
    return Response.json([]);
  });
  stubSignedInFetch(request);
  render(<MemoryRouter><App /></MemoryRouter>);
  const nav = within(await screen.findByRole('navigation', { name: 'Main navigation' }));
  const requests = nav.getByRole('link', { name: 'Requests' });
  const count = () => document.getElementById(requests.getAttribute('aria-describedby') ?? '')?.textContent;
  await screen.findByText('No active patients.');
  expect(count()).toContain('1 request');
  request.mockClear();
  held = new Promise<void>((resolve) => { release = resolve; });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  expect(count()).toContain('1 request');
  expect(screen.getByLabelText(/^Clinic time/)).toBeTruthy();
  for (const url of ['/api/staff/requests', '/api/clinic-settings']) {
    expect(request.mock.calls.filter(([path]) => path === url)).toHaveLength(1);
  }
  await act(async () => { release(); });
  held = new Promise<void>((resolve) => { release = resolve; });
  await userEvent.setup().click(nav.getByRole('link', { name: 'Medications' }));
  expect(screen.getByLabelText(/^Clinic time/)).toBeTruthy();
  expect(request.mock.calls.filter(([path]) => path === '/api/clinic-settings')).toHaveLength(2);
  await act(async () => { release(); });

  held = new Promise<void>((resolve) => { release = resolve; });
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  fireEvent(document, new Event('visibilitychange'));
  await act(async () => { release(); });
  held = new Promise<void>((resolve) => { release = resolve; });
  hidden.mockReturnValue(false);
  fireEvent(document, new Event('visibilitychange'));
  expect(count()).toBeUndefined();
  expect(screen.queryByLabelText(/^Clinic time/)).toBeNull();
  await act(async () => { release(); });
  expect(count()).toContain('1 request');
  expect(screen.getByLabelText(/^Clinic time/)).toBeTruthy();
});

it('rejects an already cancelled clinic reader without starting a request', async () => {
  const request = vi.fn<typeof fetch>(async () => Response.json({ timezone: 'UTC' }));
  stubSignedInFetch(request);
  const refresh = vi.fn();
  const invalidate = vi.fn();
  const { result } = renderHook(() => useStaffClinic(true, refresh, invalidate), { wrapper: MemoryRouter });
  await act(async () => {});
  const signal = AbortSignal.abort();
  await expect(result.current.session.read(signal)).rejects.toBe(signal.reason);
  expect(request).toHaveBeenCalledOnce();
});

const ShownPath = () => <output data-testid="path">{useLocation().pathname}</output>;
const shownPath = () => screen.getByTestId('path').textContent;

function sessionServer(initial: typeof staff | typeof patient | null, logout: () => Promise<Response> = async () => new Response(null, { status: 204 }),
  signsIn: typeof staff | typeof patient = staff) {
  let account = initial;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path) => {
    switch (String(path)) {
      case '/api/auth/session': return Response.json(account);
      case '/api/auth/accounts': return Response.json([signsIn]);
      case '/api/auth/login': return Response.json(account = signsIn);
      case '/api/auth/logout': {
        // The server ends the session even when the client never gets the response.
        account = null;
        return logout();
      }
      default: return new Response(null, { status: 404 });
    }
  }));
  return { expire: () => { account = null; } };
}

const renderAt = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /><ShownPath /></MemoryRouter>);

it.each([
  ['a confirmed sign-out', async () => new Response(null, { status: 204 })],
  ['a sign-out whose response was lost', async () => { throw new TypeError('Lost logout response'); }],
])('returns to the start page after %s, so the next staff member lands on Today', async (_, logout) => {
  sessionServer(patient, logout);
  renderAt('/settings');
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Sign out' }));
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(shownPath()).toBe('/');
  await user.click(await screen.findByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: 'Today', level: 1 });
});

it('returns to the start page when another tab signs out deliberately', async () => {
  const server = sessionServer(patient);
  renderAt('/requests');
  await screen.findByRole('button', { name: 'Sign out' });
  server.expire();
  fireEvent(window, new StorageEvent('storage', { key: 'medspread:session-changed', newValue: 'signed-out' }));
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(shownPath()).toBe('/');
});

const returnCases = [
  ['patient', patient, '/requests', 'Requests'],
  ['staff', staff, '/staff/handoff', 'Shift handoff'],
] as const;

it.each(returnCases)('returns a %s to their page after their session expires', async (_, who, path, heading) => {
  const server = sessionServer(who, undefined, who);
  renderAt(path);
  await screen.findByRole('button', { name: 'Sign out' });
  server.expire();
  fireEvent(window, new Event('medspread:session-expired'));
  await screen.findByRole('heading', { name: 'Sign in' });
  expect(shownPath()).toBe(path);
  await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: heading, level: 1 });
  expect(shownPath()).toBe(path);
});

it.each(returnCases)('keeps a %s direct link through signing in', async (_, who, path, heading) => {
  sessionServer(null, undefined, who);
  renderAt(path);
  await userEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
  await screen.findByRole('heading', { name: heading, level: 1 });
  expect(shownPath()).toBe(path);
});
