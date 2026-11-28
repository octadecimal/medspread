import { useRef, useState } from 'react';
import type { DayPlan, SchedulePreviewInput, ScheduleProposal } from '@medspread/contracts';
import { ApiError, apiRequest, jsonRequest } from '../api';
import { errorMessage, useResource } from '../catalog/resource';

export function useDay(path: string, enabled: boolean, revision?: number) {
  return useResource<DayPlan | null>(path, null, enabled, revision);
}

export function clinicDate(timezone: string, now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  return ['year', 'month', 'day'].map((part) => parts.find(({ type }) => type === part)?.value).join('-');
}

export function useRecordWrite(reload: () => void) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState('');
  const [error, setError] = useState<ApiError | null>(null);
  const [pinned, setPinned] = useState(false);
  const pending = useRef<{ request: string; key: string } | null>(null);
  const submitting = useRef(false);

  async function submit<T>(path: string, method: 'POST' | 'PUT', body: object, { idempotent = true }: { idempotent?: boolean } = {}): Promise<T | undefined> {
    if (submitting.current) return undefined;
    submitting.current = true;
    setBusy(true);
    setFailure('');
    setError(null);
    const request = JSON.stringify([path, method, body]);
    if (idempotent && pending.current?.request !== request) pending.current = { request, key: crypto.randomUUID() };
    try {
      const result = await apiRequest<T>(path, jsonRequest(method, idempotent ? { ...body, idempotencyKey: pending.current?.key } : body));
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

export async function saveSchedule(
  submit: ReturnType<typeof useRecordWrite>['submit'], dayId: string, expectedVersion: number,
  options: Pick<SchedulePreviewInput, 'scheduleFrom' | 'administrationEventId' | 'remainingOnly'> = {},
  canApply = () => true,
) {
  const path = '/days/' + dayId;
  const proposal = await submit<ScheduleProposal>(path + '/schedule-preview', 'POST', { expectedVersion, ...options });
  if (!proposal || !canApply()) return;
  const { result } = proposal;
  const attemptedApply = (result.status === 'optimal' || result.status === 'feasible') && result.unresolved.length === 0;
  const updated = attemptedApply
    ? await submit<DayPlan>(path + '/schedule-apply', 'POST', { proposalId: proposal.id, expectedVersion: result.inputVersion })
    : undefined;
  return { result, attemptedApply, updated };
}
