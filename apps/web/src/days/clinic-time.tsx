import { Temporal } from '@js-temporal/polyfill';
import { useState } from 'react';
import { formatTime, TimeField } from '../time';

const zonedAt = (instant: string, timezone: string) => Temporal.Instant.from(instant).toZonedDateTimeISO(timezone);

export function sameTimeZone(left: string, right: string) {
  return left === right || new Temporal.ZonedDateTime(0n, left).equals(new Temporal.ZonedDateTime(0n, right));
}

// The first instant of a clinic calendar date, after midnight where the clock skips it.
export function clinicDayStart(date: string, timezone: string) {
  return Temporal.PlainDate.from(date).toZonedDateTime(timezone).epochMilliseconds;
}

// A clinic date may last 23 or 25 hours, so its end is the next date's start.
export function onClinicDay(instant: number, date: string, timezone: string) {
  const next = Temporal.PlainDate.from(date).add({ days: 1 }).toString();
  return clinicDayStart(date, timezone) <= instant && instant < clinicDayStart(next, timezone);
}

// A clinic-local date and time to read. The offset shows only when the clock repeats that time.
// Exact keeps seconds and the offset, for the dose record's administration history.
export function clinicTimestamp(instant: string, timezone: string, exact = false) {
  const local = zonedAt(instant, timezone);
  const date = local.toPlainDate();
  if (exact) {
    const time = local.toPlainTime().toString({ fractionalSecondDigits: local.millisecond ? 3 : 0 });
    return date.toString() + ' ' + formatTime(time) + ' ' + local.offset;
  }
  const day = date.toLocaleString('en-US', {
    month: 'short', day: 'numeric', ...date.year !== Temporal.Now.zonedDateTimeISO(timezone).year && { year: 'numeric' },
  });
  return day + ', ' + clockLabel(local);
}

function clockLabel(local: Temporal.ZonedDateTime) {
  const time = local.toPlainTime().toString({ smallestUnit: 'minute' });
  const repeated = clinicOccurrences(local.toPlainDate().toString() + 'T' + time, local.timeZoneId).length > 1;
  return repeated ? formatTime(time) + ' ' + local.offset : formatTime(time);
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
  return local.toPlainDate().toString() === date ? clockLabel(local) : clinicTimestamp(instant, timezone);
}

export function ClinicTimeField({ label, timezone, initial, date, dateLabel = 'Given date', step = date ? 1800 : 0.001, name = 'clinicTimestamp' }: {
  label: string; timezone: string; initial: string | null | undefined; date?: string | undefined; dateLabel?: string; step?: number; name?: string;
}) {
  const start = initial ? zonedAt(initial, timezone) : null;
  const [value, setValue] = useState(() => start?.toPlainTime().toString(step < 60
    ? { fractionalSecondDigits: start.millisecond ? 3 : 0 } : { smallestUnit: 'minute' }) ?? '');
  const [chosenDate, setChosenDate] = useState(() => start?.toPlainDate().toString() ?? '');
  const [offset, setOffset] = useState(() => start && (!date || start.toPlainDate().toString() === date) ? start.offset : '');
  const clinicDate = date ?? chosenDate;
  const occurrences = value && clinicDate ? clinicOccurrences(clinicDate + 'T' + value, timezone) : [];
  const chosen = occurrences.length === 1 ? occurrences[0] : occurrences.find((option) => option.offset === offset);
  return <>
    {!date && <label>{dateLabel}
      <input type="date" required value={chosenDate}
        onChange={(event) => { setChosenDate(event.target.value); setOffset(''); }} />
    </label>}
    <TimeField label={label} step={step} required defaultValue={value}
      onChange={(time) => { setValue(time); setOffset(''); }} />
    {value && clinicDate && occurrences.length === 0 && <p className="error" role="alert">This local time does not exist in {timezone}. Enter another time.</p>}
    {occurrences.length > 1 && <label>UTC offset for repeated time
      <select required value={offset} onChange={(event) => setOffset(event.target.value)}>
        <option value="">Choose an offset</option>
        {occurrences.map((option) => <option key={option.offset}>{option.offset}</option>)}
      </select>
    </label>}
    {chosen && <p className="muted">UTC offset {chosen.offset}</p>}
  <input type="hidden" name={name} value={chosen?.toString({ timeZoneName: 'never', fractionalSecondDigits: chosen.millisecond ? 3 : 0 }) ?? ''} />
  </>;
}
