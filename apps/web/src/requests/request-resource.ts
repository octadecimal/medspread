import type { CareRequest } from '@medspread/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiRequest } from '../api';
import { useResource } from '../catalog/resource';
import { useEventRefresh } from '../event-refresh';

export function useRequests(path: '/me/requests' | '/staff/requests' | '/staff/requests/all', enabled = true) {
  const refresh = useRef<() => void>();
  const mutation = useRef({ writing: false, timer: undefined as number | undefined });
  const [stale, setStale] = useState(true);
  const revision = useRef(0);
  const invalidate = useCallback(() => {
    revision.current++;
    setStale(true);
  }, []);
  const readAssigned = useCallback(async (signal: AbortSignal) => {
    // An event or reconnect starts a read. Only the new snapshot restores the badge.
    const started = revision.current;
    try {
      const rows = await apiRequest<CareRequest[]>('/staff/requests', { signal });
      if (!signal.aborted && started === revision.current && !document.hidden && navigator.onLine) setStale(false);
      return rows;
    } catch (error) {
      if (!signal.aborted) setStale(true);
      throw error;
    }
  }, []);
  const onEvent = useCallback(() => {
    if (!mutation.current.writing && mutation.current.timer === undefined) refresh.current?.();
  }, []);
  const ready = useEventRefresh(path + '/events', onEvent, enabled, invalidate);
  const requests = useResource<CareRequest[] | null>(path === '/me/requests' ? path + '/all' : path, null, ready, 0,
    path === '/staff/requests' ? readAssigned : undefined);
  const { retry } = requests;
  useEffect(() => {
    refresh.current = retry;
    const state = mutation.current;
    return () => {
      refresh.current = undefined;
      window.clearTimeout(state.timer);
      state.timer = undefined;
    };
  }, [retry]);

  async function write<T>(save: () => Promise<T>) {
    const state = mutation.current;
    state.writing = true;
    window.clearTimeout(state.timer);
    state.timer = undefined;
    try {
      return await save();
    } finally {
      state.writing = false;
      if (refresh.current) {
        // shortcut: coalesce nearby write events, use event IDs if delayed duplicates become frequent.
        state.timer = window.setTimeout(() => {
          state.timer = undefined;
          refresh.current?.();
        }, 50);
      }
    }
  }

  return { ...requests, write, stale, refresh: onEvent, invalidate };
}
