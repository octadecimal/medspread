import { hookstate, useHookstate } from '@hookstate/core';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiRequest } from '../api';

export function useResource<T>(path: string, initial: T, enabled = true, revision = 0, read?: (signal: AbortSignal) => Promise<T>) {
  const [store] = useState(() => hookstate({ data: initial, loading: true, failure: '', status: 0, attempt: 0, requestPath: '' }));
  const resource = useHookstate(store);
  const attempt = resource.nested('attempt').get();
  const retry = useCallback(() => store.merge(({ attempt }) => ({ attempt: attempt + 1, loading: true })), [store]);
  const inFlight = useRef<AbortController>();
  const replaced = useRef<{ attempt: number; path: string; revision: number }>();
  const replace = useCallback((data: T) => {
    replaced.current = { attempt: store.nested('attempt').get(), path, revision };
    inFlight.current?.abort();
    store.merge({ data, loading: false, failure: '', status: 0, requestPath: path });
  }, [path, revision, store]);

  useEffect(() => {
    if (!enabled || (replaced.current?.attempt === attempt && replaced.current.path === path && replaced.current.revision === revision)) return;
    const controller = new AbortController();
    inFlight.current = controller;
    store.merge({ loading: true, failure: '', status: 0, requestPath: path });
    const request = read ? read(controller.signal) : apiRequest<T>(path, { signal: controller.signal });
    void request.then(
      (data) => {
        if (!controller.signal.aborted) {
          store.merge({ data, loading: false });
        }
      },
      (error: unknown) => {
        if (!controller.signal.aborted) {
          store.merge({ failure: errorMessage(error), status: error instanceof ApiError ? error.status : 0, loading: false });
        }
      },
    );
    return () => controller.abort();
  }, [attempt, enabled, path, revision, store, read]);

  return {
    data: resource.nested('data'),
    loading: resource.nested('loading'),
    failure: resource.nested('failure'),
    status: resource.nested('status'),
    requestPath: resource.nested('requestPath'),
    retry,
    replace,
  };
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    return error.fields.length
      ? error.fields.map(({ field, message }) => `${field} — ${message}`).join('\n')
      : error.message;
  }
  return 'Could not reach the app. Try again.';
}

export function LoadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <div className="card">
      <p className="error" role="alert">{message}</p>
      <button type="button" onClick={retry}>Retry</button>
    </div>
  );
}
