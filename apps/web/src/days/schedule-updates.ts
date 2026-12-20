import type { Immutable } from '@hookstate/core';
import type { AdministrationResult, DayEditResult, DayPlan, ScheduleResult } from '@medspread/contracts';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage } from '../catalog/resource';
import { saveSchedule } from './day-store';

type Recalculation = {
  day: Immutable<DayPlan>;
  administration?: { eventId: string; version: number };
  savedChange: string | undefined;
};

function scheduleChange(before: Immutable<DayPlan>, after: DayPlan) {
  const previous = new Map(before.obligations.map(({ id, currentPlannedAt }) => [id, currentPlannedAt]));
  let moved = 0;
  let scheduled = 0;
  for (const dose of after.obligations) {
    if ((dose.status !== 'pending' && dose.status !== 'delayed') || !dose.currentPlannedAt) continue;
    const oldTime = previous.get(dose.id);
    if (!oldTime) scheduled++;
    else if (Date.parse(oldTime) !== Date.parse(dose.currentPlannedAt)) moved++;
  }
  return [
    moved && `${moved} dose${moved === 1 ? '' : 's'} moved`,
    scheduled && `${scheduled} dose${scheduled === 1 ? '' : 's'} scheduled`,
  ].filter(Boolean).join(', ');
}

export function useScheduleUpdates(day: Immutable<DayPlan> | null, path: string, replace: (day: DayPlan) => void, refresh: () => void) {
  const latest = useRef(day);
  const active = useRef(false);
  const operation = useRef<AbortController>();
  const pending = useRef<Recalculation>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message: string }>();
  const [failure, setFailure] = useState<{
    version: number; savedChange: string | undefined; administrationScoped: boolean;
    result?: ScheduleResult; message?: string; fullDayRetry?: boolean;
  }>();

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      operation.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (day && (day.id !== latest.current?.id || day.version >= latest.current.version)) latest.current = day;
  }, [day]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(undefined), 5000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function publish(updated: DayPlan) {
    if (!active.current || updated.id !== latest.current?.id || updated.version < latest.current.version) return false;
    latest.current = updated;
    replace(updated);
    return true;
  }

  function begin() {
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setNotice(undefined);
    return controller;
  }

  async function recalculate(job: Recalculation, retry = false) {
    pending.current = job;
    const controller = begin();
    const { signal } = controller;
    const current = () => active.current && !signal.aborted;
    const details = { savedChange: job.savedChange, administrationScoped: Boolean(job.administration) };
    let input = job.day;
    try {
      if (retry || job.administration) {
        const refreshed = await apiRequest<DayPlan>(path, { signal }, 10_000);
        if (!current() || !publish(refreshed)) return;
        if (refreshed.scheduleStatus !== 'needs-review') {
          pending.current = undefined;
          setFailure(undefined);
          return;
        }
        input = refreshed;
        if (job.administration && job.administration.version !== input.version) {
          pending.current = undefined;
          setFailure({ ...details, version: input.version, fullDayRetry: true, message: 'The day changed since this dose was saved. Review the day before recalculating all remaining doses.' });
          return;
        }
      }
      const administrationEventId = input.version === job.administration?.version ? job.administration.eventId : undefined;
      const expected = () => current() && isCurrent(input.id, input.version);
      const schedule = await saveSchedule(<T>(path: string, method: 'POST' | 'PUT', body: object) =>
        apiRequest<T>(path, { ...jsonRequest(method, { ...body, idempotencyKey: crypto.randomUUID() }), signal }, 30_000),
      input.id, input.version, administrationEventId ? { administrationEventId } : { remainingOnly: true }, expected);
      if (!expected()) return;
      if (!schedule?.updated) {
        setFailure({ ...details, version: input.version, ...(schedule && { result: schedule.result }) });
        return;
      }
      if (!publish(schedule.updated)) return;
      const message = scheduleChange(input, schedule.updated);
      pending.current = undefined;
      setFailure(undefined);
      if (message) setNotice({ message: 'Schedule updated · ' + message });
    } catch (error) {
      if (!current()) return;
      setFailure({ ...details, version: Math.max(input.version, job.administration?.version ?? 0), message: errorMessage(error) });
      refresh();
    } finally {
      if (current()) {
        operation.current = undefined;
        setBusy(false);
      }
    }
  }

  function editSaved(updated: DayEditResult) {
    if (!publish(updated) || updated.scheduleStatus === 'draft') return;
    if (updated.scheduleTimingChanged || (operation.current && !pending.current?.administration)) {
      void recalculate({ day: updated, savedChange: 'Change saved.' });
    }
  }

  function administrationSaved(saved: AdministrationResult, replan: boolean) {
    const before = latest.current;
    if (!active.current || !replan || !before) return false;
    void recalculate({ day: before, savedChange: 'Dose record saved.', administration: { eventId: saved.event.id, version: saved.ownerDayVersion } });
    return true;
  }

  function manualSaved(updated: DayPlan) {
    if (!publish(updated)) return false;
    if (operation.current) {
      operation.current.abort();
      operation.current = undefined;
      setBusy(false);
    }
    pending.current = undefined;
    setFailure(undefined);
    setNotice(undefined);
    return true;
  }

  function retry() {
    if (!operation.current && pending.current) void recalculate(pending.current, true);
  }

  function recalculateRemaining() {
    if (!operation.current && latest.current) {
      void recalculate({ day: latest.current, savedChange: failure?.savedChange }, true);
    }
  }

  function isCurrent(id: string, version: number) {
    return active.current && latest.current?.id === id && latest.current.version === version;
  }

  const needsReview = failure && !(day?.scheduleStatus === 'approved' && day.version > failure.version)
    ? failure : undefined;
  return { busy, notice, failure: needsReview, editSaved, administrationSaved, manualSaved, retry, recalculateRemaining, isCurrent };
}
