import type { CareRequest } from '@medspread/contracts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PatientRequests } from './PatientRequests';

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
  let history = [item];
  let finishStale: ((response: Response) => void) | undefined;
  let holdNextRead = false;
  let staleSignal: AbortSignal | null | undefined;
  const fetchRequests = vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/me/request-recipients') return Response.json([recipient]);
    expect(path).toBe('/api/me/requests');
    if (holdNextRead) {
      holdNextRead = false;
      staleSignal = options?.signal;
      return new Promise((resolve) => { finishStale = resolve; });
    }
    return Response.json(history);
  });
  vi.stubGlobal('fetch', fetchRequests);
  const { unmount } = await act(async () => render(<PatientRequests />));
  expect(screen.getByText('Sent', { exact: true })).toBeTruthy();
  expect(streams.map(({ url }) => url)).toEqual(['/api/me/requests/events']);
  const stream = streams[0]!;

  history = [{ ...item, status: 'in-progress' }];
  await act(async () => { stream.dispatchEvent(new Event('open')); });
  expect(screen.getByText('In progress', { exact: true })).toBeTruthy();
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Make a request' })); });
  fireEvent.click(screen.getByRole('button', { name: /Avery Brooks\s*Nurse/ }));
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
  fireEvent.change(draft, { target: { value: 'A draft to keep' } });
  draft.focus();

  holdNextRead = true;
  act(() => { stream.dispatchEvent(new Event('changed')); });
  expect(finishStale).toBeTypeOf('function');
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
