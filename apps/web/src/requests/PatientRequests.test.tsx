import type { CareRequest } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PatientRequests } from './PatientRequests';
import { MemoryRouter } from 'react-router';
import { StaffRequests } from './StaffRequests';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('refreshes history on open, change and reconnect while preserving a draft and ignoring stale reads', async () => {
  vi.useFakeTimers();
  const streams: TestStream[] = [];
  class TestStream extends EventTarget {
    static readonly CONNECTING = 0;
    static readonly CLOSED = 2;
    readyState = TestStream.CONNECTING;
    close = vi.fn();

    constructor(readonly url: string) {
      super();
      streams.push(this);
    }
  }
  vi.stubGlobal('EventSource', TestStream);
  const recipient = { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' };
  const item: CareRequest = {
    id: 'request', patientName: 'Test Patient', recipient, message: 'Original request',
    status: 'sent', createdAt: '2026-11-27T12:00:00Z',
  };
  const newerCompleted = { ...item, id: 'newer', message: 'Newer completed request', status: 'completed' } as const;
  let history = [item];
  let finishStale: ((response: Response) => void) | undefined;
  let holdNextRead = false;
  let staleSignal: AbortSignal | null | undefined;
  const fetchRequests = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/me/request-recipients') return Response.json([recipient]);
    expect(path).toBe('/api/me/requests/all');
    if (holdNextRead) {
      holdNextRead = false;
      staleSignal = options?.signal;
      return new Promise((resolve) => { finishStale = resolve; });
    }
    return Response.json(history);
  });
  vi.stubGlobal('fetch', fetchRequests);
  const { unmount } = await act(async () => render(<PatientRequests />));
  expect(fetchRequests).not.toHaveBeenCalled();
  expect(streams.map(({ url }) => url)).toEqual(['/api/me/requests/events']);
  const stream = streams[0]!;

  history = [newerCompleted, { ...item, status: 'in-progress' }];
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(fetchRequests).toHaveBeenCalledOnce();
  expect(screen.getByText('In progress', { exact: true })).toBeTruthy();
  expect(within(screen.getByRole('list', { name: 'Request history' })).getAllByRole('listitem')[0]?.textContent)
    .toContain(item.message);
  expect(screen.getByRole('button', { name: 'Meal replacement' })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Message staff' })); });
  expect(screen.getByRole('button', { name: 'Message staff', pressed: true })).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Meal replacement' }).disabled).toBe(true);
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  fireEvent.change(screen.getByRole('combobox', { name: 'Staff member' }), { target: { value: recipient.id } });
  fireEvent.change(draft, { target: { value: 'A draft to keep' } });
  draft.focus();

  holdNextRead = true;
  act(() => { stream.dispatchEvent(new Event('changed')); });
  expect(finishStale).toBeTypeOf('function');
  expect(screen.getByText('In progress', { exact: true })).toBeTruthy();
  stream.dispatchEvent(new Event('error'));
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(streams).toHaveLength(1);
  history = [{ ...item, status: 'completed' }];
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(staleSignal?.aborted).toBe(true);
  await act(async () => { finishStale!(Response.json([item])); });
  expect(screen.getByText('Completed', { exact: true })).toBeTruthy();
  expect(screen.getByRole('textbox', { name: 'Message' })).toBe(draft);
  expect(draft.value).toBe('A draft to keep');
  expect(document.activeElement).toBe(draft);

  stream.readyState = TestStream.CLOSED;
  await act(async () => { stream.dispatchEvent(new Event('error')); });
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(streams).toHaveLength(2);
  const replacement = streams[1]!;
  replacement.readyState = TestStream.CLOSED;
  await act(async () => { replacement.dispatchEvent(new Event('error')); });
  const reads = fetchRequests.mock.calls.length;
  unmount();
  replacement.dispatchEvent(new Event('changed'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(stream.close).toHaveBeenCalledOnce();
  expect(replacement.close).toHaveBeenCalledOnce();
  expect(streams).toHaveLength(2);
  expect(fetchRequests).toHaveBeenCalledTimes(reads);
});

it.each([false, true])('coalesces a staff write with its live event (stream first=%s)', async (streamFirst) => {
  vi.useFakeTimers();
  const stream = Object.assign(new EventTarget(), { close: vi.fn() });
  vi.stubGlobal('EventSource', function () { return stream; });
  const recipient = { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' };
  let item: CareRequest = {
    id: 'request', patientName: 'Test Patient', recipient, message: 'Existing request',
    status: 'sent', createdAt: '2026-11-27T12:00:00Z',
  };
  let complete!: (response: Response) => void;
  const pending = new Promise<Response>((resolve) => { complete = resolve; });
  let reads = 0;
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (_path, options) => {
    if (options?.method === 'PUT') return pending;
    reads++;
    return Response.json([item]);
  }));
  await act(async () => { render(<MemoryRouter><StaffRequests /></MemoryRouter>); });
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(reads).toBe(1);
  fireEvent.click(screen.getByRole('button', { name: 'Mark in progress' }));
  item = { ...item, status: 'in-progress' };
  if (streamFirst) {
    act(() => { stream.dispatchEvent(new Event('changed')); });
    expect(reads).toBe(1);
  }
  await act(async () => complete(Response.json(item)));
  if (!streamFirst) act(() => { stream.dispatchEvent(new Event('changed')); });
  await act(async () => vi.advanceTimersByTimeAsync(100));
  expect(reads).toBe(2);
  expect(screen.getByRole('button', { name: 'Mark completed' })).toBeTruthy();
});
