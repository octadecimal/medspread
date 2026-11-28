import { Temporal } from '@js-temporal/polyfill';
import { useCallback, useEffect, useLayoutEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { clinicDate } from './day-store';

// Let a slow read finish across the first refresh interval.
export const dayReadDeadlineMs = 90_000;

export function useDayRefresh(timezone: string | undefined, request: Date, pending: boolean, setRequest: Dispatch<SetStateAction<Date>>) {
  const latest = useRef({ timezone, request, pending });
  useLayoutEffect(() => { latest.current = { timezone, request, pending }; }, [timezone, request, pending]);

  const refreshVisible = useCallback(() => {
    if (document.visibilityState === 'hidden') return;
    const { timezone, request, pending } = latest.current;
    const now = new Date();
    if (!pending || (timezone && clinicDate(timezone, now) !== clinicDate(timezone, request))) {
      setRequest((current) => current === request ? now : current);
    }
  }, [setRequest]);

  useEffect(() => {
    const interval = window.setInterval(refreshVisible, 60_000);
    window.addEventListener('focus', refreshVisible);
    document.addEventListener('visibilitychange', refreshVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshVisible);
      document.removeEventListener('visibilitychange', refreshVisible);
    };
  }, [refreshVisible]);

  useEffect(() => {
    if (!timezone) return;
    let rollover: number;
    const scheduleMidnight = () => {
      const midnight = Temporal.Now.instant().toZonedDateTimeISO(timezone).add({ days: 1 }).startOfDay();
      rollover = window.setTimeout(() => {
        scheduleMidnight();
        refreshVisible();
      }, midnight.epochMilliseconds - Date.now());
    };
    scheduleMidnight();
    return () => window.clearTimeout(rollover);
  }, [timezone, refreshVisible]);
}
