import { Temporal } from '@js-temporal/polyfill';
import type { DayMeeting, LocalWindow, MeetingInput, ScheduleDay, ScheduleInput } from '@medspread/contracts';

export const minute = 60_000;
export const iso = (time: number) => new Date(time).toISOString();

export interface Slot {
  time: number;
  localTime: string;
  offset: string;
}

function zoned(time: number, timezone: string) {
  return Temporal.Instant.fromEpochMilliseconds(time).toZonedDateTimeISO(timezone);
}

export function localDateAt(time: number, timezone: string) {
  return zoned(time, timezone).toPlainDate().toString();
}

export function sameTimeZone(left: string, right: string) {
  return left === right || zoned(0, left).equals(zoned(0, right));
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

export function occurrences(day: Pick<ScheduleDay, 'date' | 'timezone'>, time: string, includeGap = false) {
  const local = Temporal.PlainDateTime.from(day.date + 'T' + time);
  const earlier = local.toZonedDateTime(day.timezone, { disambiguation: 'earlier' });
  const later = local.toZonedDateTime(day.timezone, { disambiguation: 'later' });
  return (earlier.equals(later) ? [earlier] : [earlier, later]).filter((value) => includeGap || value.toPlainDateTime().equals(local));
}

export function meetingOccurrences(day: Pick<ScheduleDay, 'date' | 'timezone'>, { id, rules }: DayMeeting) {
  const starts = occurrences(day, rules.startTime);
  return starts.map(({ epochMilliseconds, offset }) => ({
    itemId: starts.length === 1 ? id : id + offset, epochMilliseconds,
  }));
}

function windowEdge(day: Pick<ScheduleDay, 'date' | 'timezone'>, window: LocalWindow, at: number, edge: keyof LocalWindow): number {
  const start = edge === 'start';
  const local = zoned(at, day.timezone);
  const bound = Temporal.Instant.from(`${day.date}T${window[edge]}${local.offset}`).epochMilliseconds;
  const transition = (start ? zoned(at + 1, day.timezone) : local)
    .getTimeZoneTransition(start ? 'previous' : 'next')?.epochMilliseconds;
  if (transition === undefined || (start ? bound >= transition : bound < transition)) return bound;

  // Adjacent instants stay in the same window only when both sides of the clock change qualify.
  const adjacent = start ? transition - 1 : transition;
  return localDateAt(adjacent, day.timezone) === day.date && actualWithin(adjacent, day.timezone, window)
    ? windowEdge(day, window, adjacent, edge) : start ? transition : transition - 1;
}

export function effectiveMedicationWindow(
  day: Pick<ScheduleDay, 'date' | 'timezone' | 'medicationWindow'>, allowedWindows: LocalWindow[], at: number,
) {
  if (localDateAt(at, day.timezone) !== day.date) return null;
  const daily = day.medicationWindow;
  const available = allowedWindows.length ? allowedWindows.map(({ start, end }) => ({
    start: start < daily.start ? daily.start : start, end: end > daily.end ? daily.end : end,
  })).filter(({ start, end }) => start <= end).sort((a, b) => a.start.localeCompare(b.start)) : [daily];
  const contiguous: LocalWindow[] = [];
  for (const window of available) {
    const last = contiguous.at(-1);
    if (!last || last.end < window.start) contiguous.push({ ...window });
    else if (last.end < window.end) last.end = window.end;
  }
  const window = contiguous.find((window) => actualWithin(at, day.timezone, window));
  return window ? { start: windowEdge(day, window, at, 'start'), end: windowEdge(day, window, at, 'end') } : null;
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

// Every half-hour instant on the clinic day, in time order. A repeated time appears twice.
export function slotGrid(day: Pick<ScheduleDay, 'date' | 'timezone'>) {
  const grid: Slot[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    for (const half of ['00', '30']) {
      const localTime = String(hour).padStart(2, '0') + ':' + half;
      for (const instance of occurrences(day, localTime)) {
        grid.push({ time: instance.epochMilliseconds, localTime, offset: instance.offset });
      }
    }
  }
  return grid.sort((a, b) => a.time - b.time);
}

// When the daily medication window opens on this clinic day. Planning from then or earlier is planning the whole day.
export function windowOpening(day: Pick<ScheduleDay, 'date' | 'timezone' | 'medicationWindow'>) {
  return slotGrid(day).find(({ localTime }) => within(localTime, day.medicationWindow))?.time;
}

export function buildCalendar({ day, blockedIntervals = [] }: Pick<ScheduleInput, 'day' | 'blockedIntervals'>, earliest = -Infinity) {
  const [start, end] = dayBounds(day);
  const meetingGaps: string[] = [];
  const blocks = blockedIntervals.map(({ startAt, endAt }) => ({
    start: Date.parse(startAt), end: Date.parse(endAt),
  }));
  const meetingBlocks: { name: string; start: number; end: number }[] = [];
  for (const { meetingId, rules } of day.meetings) {
    const overlap = meetingOverlap(day, rules, start, end);
    if (!overlap) continue;
    if (overlap.gap) meetingGaps.push(meetingId);
    blocks.push(...overlap.blocks);
    meetingBlocks.push(...overlap.blocks.map((block) => ({ ...block, name: rules.name })));
  }

  const merged: typeof blocks = [];
  for (const block of blocks.filter((block) => block.start < end && block.end > start && block.start < block.end)
    .sort((a, b) => a.start - b.start)) {
    const previous = merged.at(-1);
    if (previous && previous.end >= block.start) previous.end = Math.max(previous.end, block.end);
    else merged.push(block);
  }
  const isBlocked = (time: number) => merged.some((block) => block.start <= time && time < block.end);
  const grid = slotGrid(day);
  const available = grid.filter((slot) => slot.time >= earliest && within(slot.localTime, day.medicationWindow) && !isBlocked(slot.time));
  const blockingMeeting = (time: number) => meetingBlocks.find((block) => block.start <= time && time < block.end)?.name;
  return { start, end, grid, available, isBlocked, meetingGaps, blockingMeeting };
}
