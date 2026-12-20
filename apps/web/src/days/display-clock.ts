import { Temporal } from '@js-temporal/polyfill';
import { useEffect, useState } from 'react';

export function useDisplayClock(timezone: string, date?: string, slots: readonly number[] = []) {
  const [now, setNow] = useState(Date.now);
  const schedule = slots.join(',');
  useEffect(() => {
    const times = schedule ? schedule.split(',').map(Number) : [];
    let timer: number;
    const update = () => {
      window.clearTimeout(timer);
      const current = Date.now();
      setNow(current);
      const local = Temporal.Instant.fromEpochMilliseconds(current).toZonedDateTimeISO(timezone);
      const midnight = local.toPlainDate().add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds;
      let next = Math.min(current + 60000 - current % 60000, midnight);
      for (const at of times) {
        if (at >= current) next = Math.min(next, at + 1);
        else next = Math.min(next, current + 60000 - (current - at) % 60000);
      }
      timer = window.setTimeout(update, next - current);
    };
    const resume = () => { if (!document.hidden) update(); };
    update();
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [timezone, date, schedule]);
  return now;
}
