import { Temporal } from '@js-temporal/polyfill';
import type { LocalWindow, MeetingInput, ScheduleDay, ScheduleInput } from '@medspread/contracts';

export const minute = 60_000;
export const iso = (time: number) => new Date(time).toISOString();

export interface Slot {
  time: number;
  localTime: string;
  offset: string;
  availableMinutes: number;
}

function zoned(time: number, timezone: string) {
  return Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(timezone);
}

export function localDateAt(time: number, timezone: string) {
  return zoned(time, timezone).toPlainDate().toString();
}

export function localTimeAt(time: number, timezone: string) {
  return zoned(time, timezone).toPlainTime().toString({ smallestUnit: 'minute' });
}

export function actualWithin(time: number, timezone: string, window: LocalWindow) {
  const local = zoned(time, timezone).toPlainTime();
  return Temporal.PlainTime.compare(local, window.start) >= 0 && Temporal.PlainTime.compare(local, window.end) <= 0;
}

export function dayBounds(day: Pick<ScheduleDay, 'date' | 'timezone'>) {
  const date = Temporal.PlainDate.from(day.date);
  return [date.toZonedDateTime(day.timezone).epochMilliseconds,
    date.add({ days: 1 }).toZonedDateTime(day.timezone).epochMilliseconds] as const;
}

export function within(time: string, { start, end }: LocalWindow) {
  return start <= time && time <= end;
}

function occurrences(day: Pick<ScheduleDay, 'date' | 'timezone'>, time: string, includeGap = false) {
  const local = Temporal.PlainDateTime.from(day.date + 'T' + time);
  const earlier = local.toZonedDateTime(day.timezone, { disambiguation: 'earlier' });
  const later = local.toZonedDateTime(day.timezone, { disambiguation: 'later' });
  return (earlier.equals(later) ? [earlier] : [earlier, later]).filter((value) => includeGap || value.toPlainDateTime().equals(local));
}

function meetingOverlap(day: Pick<ScheduleDay, 'date' | 'timezone'>, rules: MeetingInput, start: number, end: number) {
  const elapsed = rules.durationMinutes * minute;
  const overlaps = (time: number) => time < end && time + elapsed > start;
  const instances = occurrences(day, rules.startTime);
  const gap = instances.length === 0 && occurrences(day, rules.startTime, true)
    .some((instance) => overlaps(instance.epochMilliseconds));
  const blocks = instances.map(({ epochMilliseconds }) => epochMilliseconds).filter(overlaps)
    .map((time) => ({ start: time, end: time + elapsed }));
  if (gap || blocks.length) return { blocks, gap };
}

export function buildCalendar({ day, blockedIntervals = [] }: Pick<ScheduleInput, 'day' | 'blockedIntervals'>, earliest = -Infinity) {
  const [start, end] = dayBounds(day);
  const meetingGaps: string[] = [];
  const blocks = blockedIntervals.map(({ startAt, endAt }) => ({
    start: Date.parse(startAt), end: Date.parse(endAt),
  }));
  for (const { meetingId, rules } of day.meetings) {
    const overlap = meetingOverlap(day, rules, start, end);
    if (!overlap) continue;
    if (overlap.gap) meetingGaps.push(meetingId);
    blocks.push(...overlap.blocks);
  }

  const merged: typeof blocks = [];
  for (const block of blocks.filter((block) => block.start < end && block.end > start && block.start < block.end)
    .sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && previous.end >= block.start) previous.end = Math.max(previous.end, block.end);
    else merged.push(block);
  }
  const isBlocked = (time: number) => merged.some((block) => block.start <= time && time < block.end);
  const grid: Slot[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    for (const half of ['00', '30']) {
      const localTime = String(hour).padStart(2, '0') + ':' + half;
      for (const instance of occurrences(day, localTime)) {
        grid.push({ time: instance.epochMilliseconds, localTime, offset: instance.offset, availableMinutes: 0 });
      }
    }
  }
  grid.sort((a, b) => a.time - b.time);
  const available = grid.filter((slot) => slot.time >= earliest && within(slot.localTime, day.medicationWindow) && !isBlocked(slot.time));
  const origin = available[0]?.time ?? start;
  for (const slot of available) {
    const blocked = merged.reduce((sum, block) => sum
      + Math.max(0, Math.min(block.end, slot.time) - Math.max(block.start, origin)), 0);
    slot.availableMinutes = (slot.time - origin - blocked) / minute;
  }
  return { start, end, grid, available, isBlocked, meetingGaps };
}
