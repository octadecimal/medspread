import { Temporal } from '@js-temporal/polyfill';
import { useState } from 'react';

const zonedAt = (instant: string, timezone: string) => Temporal.Instant.from(instant).toZonedDateTimeISO(timezone);

export function clinicTimestamp(instant: string, timezone: string, exact = false) {
  const local = zonedAt(instant, timezone);
  const time = local.toPlainTime().toString(exact
    ? { fractionalSecondDigits: local.millisecond ? 3 : 0 }
    : { smallestUnit: 'minute' });
  return local.toPlainDate().toString() + ' ' + time + ' ' + local.offset;
}

export function clinicOccurrences(value: string, timezone: string) {
  try {
    const local = Temporal.PlainDateTime.from(value);
    const earlier = local.toZonedDateTime(timezone, { disambiguation: 'earlier' });
    const later = local.toZonedDateTime(timezone, { disambiguation: 'later' });
    return (earlier.equals(later) ? [earlier] : [earlier, later]).filter((option) => option.toPlainDateTime().equals(local));
  } catch {
    return [];
  }
}

export function plannedTime(instant: string, date: string, timezone: string) {
  const local = zonedAt(instant, timezone);
  if (local.toPlainDate().toString() !== date) return clinicTimestamp(instant, timezone);
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' });
  return clinicOccurrences(date + 'T' + time, timezone).length > 1 ? time + ' ' + local.offset : time;
}

export function ClinicTimeField({ label, timezone, initial, date, step = date ? 1800 : 0.001 }: {
  label: string; timezone: string; initial?: string | null; date?: string; step?: number;
}) {
  const start = initial ? zonedAt(initial, timezone) : null;
  const [value, setValue] = useState(() => start ? date
    ? start.toPlainTime().toString(step < 60 ? { fractionalSecondDigits: 3 } : { smallestUnit: 'minute' })
    : start.toPlainDateTime().toString({ fractionalSecondDigits: 3 }) : '');
  const [offset, setOffset] = useState(() => start && (!date || start.toPlainDate().toString() === date) ? start.offset : '');
  const occurrences = value ? clinicOccurrences(date ? date + 'T' + value : value, timezone) : [];
  const chosen = occurrences.length === 1 ? occurrences[0] : occurrences.find((option) => option.offset === offset);
  return <>
    <label>{label}
      <input type={date ? 'time' : 'datetime-local'} step={step} required value={value}
        onChange={(event) => { setValue(event.target.value); setOffset(''); }} />
    </label>
    {value && occurrences.length === 0 && <p className="error" role="alert">This local time does not exist in {timezone}. Enter another time.</p>}
    {occurrences.length > 1 && <label>UTC offset for repeated time
      <select required value={offset} onChange={(event) => setOffset(event.target.value)}>
        <option value="">Choose an offset</option>
        {occurrences.map((option) => <option key={option.offset}>{option.offset}</option>)}
      </select>
    </label>}
    {chosen && <p className="muted">UTC offset {chosen.offset}</p>}
    <input type="hidden" name="clinicTimestamp" value={chosen?.toString({ timeZoneName: 'never', fractionalSecondDigits: chosen.millisecond ? 3 : 0 }) ?? ''} />
  </>;
}
