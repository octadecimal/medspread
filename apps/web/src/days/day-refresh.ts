import { Temporal } from '@js-temporal/polyfill';
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { clinicDate } from './day-store';

// Let a slow read finish across the first refresh interval.
export const dayReadDeadlineMs = 90_000;

export function useDayRefresh(timezone: string | undefined, request: Date, pending: boolean, setRequest: Dispatch<SetStateAction<Date>>) {
  useEffect(() => {
    const refreshVisible = () => {
      if (document.visibilityState === 'hidden') return;
      const now = new Date();
      const changedDate = timezone && clinicDate(timezone, now) !== clinicDate(timezone, request);
      if (!pending || changedDate) setRequest((current) => current === request ? now : current);
    };
    const interval = window.setInterval(refreshVisible, 60_000);
    const midnight = timezone && Temporal.Now.instant().toZonedDateTimeISO(timezone).add({ days: 1 }).startOfDay();
    const rollover = midnight ? window.setTimeout(refreshVisible, midnight.epochMilliseconds - Date.now()) : undefined;
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(interval);
      window.clearTimeout(rollover);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [timezone, request, pending, setRequest]);
}
