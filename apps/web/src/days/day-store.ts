import { useRef, useState } from 'react';
import type { DayPlan } from '@medspread/contracts';
import { ApiError, apiRequest, jsonRequest } from '../api';
import { errorMessage, useResource } from '../catalog/resource';

export function useDay(path: string, enabled: boolean) {
  return useResource<DayPlan | null>(path, null, enabled);
}

export function clinicDate(timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date());
  return ['year', 'month', 'day'].map((part) => parts.find(({ type }) => type === part)?.value).join('-');
}

export function useRecordWrite(reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [pinned, setPinned] = useState(false);
  const pending = useRef<{ request: string; key: string } | null>(null);
  const submitting = useRef(false);

  async function submit<T>(path: string, method: 'POST' | 'PUT', body: object): Promise<T | undefined> {
    if (submitting.current) return undefined;
    submitting.current = true;
    setBusy(true);
    setFailure('');
    setError(null);
    const request = JSON.stringify([path, method, body]);
    if (pending.current?.request !== request) pending.current = { request, key: crypto.randomUUID() };
    try {
      const result = await apiRequest<T>(path, jsonRequest(method, { ...body, idempotencyKey: pending.current.key }));
      pending.current = null;
      setPinned(false);
      return result;
    } catch (error) {
      setFailure(errorMessage(error));
      if (error instanceof ApiError) setError(error);
      if (error instanceof ApiError && error.status === 409) {
        pending.current = null;
        setPinned(error.code === 'pinned-cancellation');
        if (error.code !== 'pinned-cancellation') reload();
      }
      return undefined;
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }
  return { submit, busy, failure, error, pinned };
}
