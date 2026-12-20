import type { ClinicSettings } from '@medspread/contracts';
import { createContext, useContext, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { ApiError, apiRequest } from './api';
import { useResource } from './catalog/resource';

function readSettings(signal: AbortSignal, timeout?: number) {
  return apiRequest<ClinicSettings>('/clinic-settings', { signal }, timeout);
}

// A shell owns only in-flight reads. Every subsequent page refresh goes to the server.
function clinicSession(publish: (timezone?: string) => void) {
  let pending: { controller: AbortController; readers: Set<AbortSignal>; result: Promise<ClinicSettings> } | undefined;
  function invalidate() {
    // Page readers can finish, but the header needs a new snapshot on resume.
    pending = undefined;
    publish();
  }
  function saved(settings: ClinicSettings) {
    pending?.controller.abort();
    pending = undefined;
    publish(settings?.timezone);
  }
  function read(signal: AbortSignal, timeout?: number) {
    if (signal.aborted) return Promise.reject<ClinicSettings>(signal.reason);
    if (!pending) {
      const controller = new AbortController();
      const result = readSettings(controller.signal).then((settings) => {
        controller.signal.throwIfAborted();
        if (pending?.controller === controller) publish(settings?.timezone);
        return settings;
      }).catch((error: unknown) => {
        if (pending?.controller === controller) publish();
        throw error;
      }).finally(() => {
        if (pending?.controller === controller) pending = undefined;
      });
      pending = { controller, readers: new Set(), result };
    }
    const flight = pending;
    flight.readers.add(signal);
    const release = () => {
      flight.readers.delete(signal);
      if (!flight.readers.size) {
        flight.controller.abort();
        if (pending === flight) pending = undefined;
      }
    };
    // A short header deadline must never cancel a page's longer read.
    return new Promise<ClinicSettings>((resolve, reject) => {
      const cancel = () => {
        window.clearTimeout(deadline);
        release();
        reject(signal.reason);
      };
      const deadline = timeout === undefined ? undefined : window.setTimeout(() => {
        signal.removeEventListener('abort', cancel);
        if (pending === flight) publish();
        release();
        reject(new ApiError(0, 'Could not reach Medspread. Check your connection and try again.'));
      }, timeout);
      signal.addEventListener('abort', cancel, { once: true });
      void flight.result.then(resolve, reject).finally(() => {
        window.clearTimeout(deadline);
        signal.removeEventListener('abort', cancel);
      });
    });
  }
  return { read, saved, invalidate, busy: () => !!pending };
}

export const ClinicSession = createContext<Pick<ReturnType<typeof clinicSession>, 'read' | 'saved'>>({ read: readSettings, saved: () => {} });

export function useClinicSettings(enabled = true) {
  const { read, saved } = useContext(ClinicSession);
  const resource = useResource<ClinicSettings | null>('/clinic-settings', null, enabled, 0, read);
  return { ...resource, saved };
}

export function useStaffClinic(active: boolean, refresh: () => void, invalidateRequests: () => void) {
  const { pathname } = useLocation();
  const [timezone, publish] = useState<string>();
  const [session] = useState(() => clinicSession(publish));
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const hide = () => {
      setVisible(false);
      session.invalidate();
      invalidateRequests();
    };
    if (!active) return hide();
    const controller = new AbortController();
    const fallback = () => {
      if (!session.busy()) void session.read(controller.signal, 10_000).catch(() => {});
    };
    const resume = () => {
      if (document.hidden || !navigator.onLine) return hide();
      setVisible(true);
      refresh();
      fallback();
    };
    const visibility = () => document.hidden ? hide() : resume();
    // Child effects start page reads first, including Today's longer deadline.
    if (document.hidden || !navigator.onLine) hide();
    else {
      setVisible(true);
      fallback();
    }
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    window.addEventListener('offline', hide);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      controller.abort();
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      window.removeEventListener('offline', hide);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, refresh, invalidateRequests, session, pathname]);
  return { session, timezone, visible: active && visible };
}
