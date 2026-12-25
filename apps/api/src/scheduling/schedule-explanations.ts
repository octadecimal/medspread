import type { LocalWindow, ScheduleInput, ScheduleIssue } from '@medspread/contracts';
import { type Anchor, pairMinimum } from './schedule-context';
import { type buildCalendar, localTimeAt, minute, within } from './schedule-time';

// Words for each scheduling rule, built from the medication, the limit and the time left. The scheduler
// stores them with its result, so every screen that reads the result can show them.

interface Context {
  day: ScheduleInput['day'];
  calendar: ReturnType<typeof buildCalendar>;
  earliest: number;
  anchors: Anchor[];
  selectedIds: Set<string>;
}

function clock(time: string) {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}:${time.slice(3, 5)} ${hour < 12 ? 'AM' : 'PM'}`;
}

function duration(minutes: number) {
  return [minutes >= 60 && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(' ') || '0 min';
}

const doses = (count: number) => `${count} ${count === 1 ? 'dose' : 'doses'}`;
const list = (items: string[]) => items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
const windowList = (windows: LocalWindow[]) => list(windows.map(({ start, end }) => `${clock(start)}–${clock(end)}`));

function subject({ day, calendar, earliest, anchors, selectedIds }: Context, issue: ScheduleIssue) {
  const obligations = day.obligations.filter(({ id }) => issue.obligationIds.includes(id));
  const describe = (id: string) => {
    const rules = day.medications.find(({ medicationId }) => medicationId === id)?.rules
      ?? day.obligations.find(({ medication }) => medication.medicationId === id)?.medication.rules;
    if (!rules) return undefined;
    const own = day.obligations.filter(({ medication, status }) => medication.medicationId === id && status !== 'cancelled');
    const lastAllowed = rules.allowedWindows.map(({ end }) => end).sort().at(-1);
    const end = lastAllowed && lastAllowed < day.medicationWindow.end ? lastAllowed : day.medicationWindow.end;
    // Times this medication could still use on its own.
    const open = () => calendar.grid.filter((slot) => slot.time >= earliest && within(slot.localTime, day.medicationWindow)
      && (!rules.allowedWindows.length || rules.allowedWindows.some((window) => within(slot.localTime, window))));
    return { id, rules, name: rules.name, own, end, open, waiting: own.filter((dose) => selectedIds.has(dose.id)).length };
  };
  const medications = issue.medicationIds.flatMap((id) => describe(id) ?? []);
  return { obligations, medications, anchors: anchors.filter(({ dose }) => issue.obligationIds.includes(dose.id)) };
}

/** Why the doses still to be planned can't be placed. */
export function explainConflict(context: Context, issue: ScheduleIssue): string {
  const { day, calendar, earliest } = context;
  const { obligations, medications } = subject(context, issue);
  const [medication, other] = medications;
  if (!medication) return issue.message;
  const { name, rules, own, end, waiting } = medication;
  const from = Number.isFinite(earliest) ? localTimeAt(earliest, day.timezone) : undefined;
  switch (issue.ruleId) {
    case 'required-count':
      if (!day.medications.some(({ medicationId }) => medicationId === medication.id)) {
        return `${name} is no longer on this day, so ${doses(obligations.length)} can’t be placed.`;
      }
      if (own.length !== rules.requiredCount) return `${name} needs ${doses(rules.requiredCount)} a day, but this day has ${own.length}.`;
      if (rules.requiredCount > rules.dailyMaximum) {
        return `${name} needs ${doses(rules.requiredCount)} a day, more than its daily maximum of ${rules.dailyMaximum}.`;
      }
      return `${name} has fixed times that repeat or outnumber its ${doses(rules.requiredCount)} a day.`;
    case 'daily-maximum':
      return `${name} allows at most ${doses(rules.dailyMaximum)} a day, and ${obligations.length} are due or recorded.`;
    case 'clinic-window':
      return `No half-hour time for ${name} falls between ${clock(day.medicationWindow.start)} and ${clock(day.medicationWindow.end)}.`;
    case 'past-slot':
      return `${name} has no time left. Planning starts at ${clock(from ?? day.medicationWindow.start)}, `
        + (rules.allowedWindows.length ? `and it can only be taken ${windowList(rules.allowedWindows)}.`
          : `and this day ends at ${clock(day.medicationWindow.end)}.`);
    case 'medication-window':
      return `${name} can only be taken ${windowList(rules.allowedWindows)}. ${doses(Math.max(1, waiting))} can’t fit then.`;
    case 'meeting': {
      const events = [...new Set(medication.open().flatMap((slot) => calendar.blockingMeeting(slot.time) ?? []))];
      return `${name} can’t be taken during ${events.length ? list(events) : 'an event'}, and no other time is open before ${clock(end)}.`;
    }
    case 'fixed-time': {
      const passed = from && rules.fixedTimes.some((time) => time < from) ? ` Planning starts at ${clock(from)}.` : '';
      return `${name} must be taken at ${list(rules.fixedTimes.map(clock))}, and not every time can be used.${passed}`;
    }
    case 'pinned-time': {
      const pinned = obligations.filter(({ pinnedAt }) => pinnedAt !== null);
      return pinned.length === 1
        ? `${name} dose ${pinned[0]!.ordinal} is pinned at ${clock(localTimeAt(Date.parse(pinned[0]!.pinnedAt!), day.timezone))}, which its other rules don’t allow.`
        : `The pinned times for ${name} conflict with its other rules.`;
    }
    case 'minimum-interval': {
      const minimum = rules.minIntervalMinutes ?? 0;
      let next = -Infinity;
      let fit = 0;
      for (const { time } of medication.open()) {
        if (time < next || calendar.isBlocked(time)
          || context.anchors.some((anchor) => anchor.dose.medication.medicationId === medication.id
            && Math.abs(anchor.time - time) < minimum * minute)) continue;
        fit += 1;
        next = time + minimum * minute;
      }
      const short = waiting - fit;
      return `${name} needs ${duration(minimum)} between doses. `
        + (short > 0 ? `${doses(short)} can’t fit before ${clock(end)}.` : `${doses(waiting)} can’t all fit before ${clock(end)}.`);
    }
    case 'maximum-interval':
      return `${name} allows at most ${duration(rules.maxIntervalMinutes ?? 0)} between doses, and they can’t be planned that close together.`;
    case 'pair-separation': {
      if (!other) return issue.message;
      const apart = duration(pairMinimum({ medicationId: medication.id, rules }, { medicationId: other.id, rules: other.rules }));
      return `${name} and ${other.name} must be ${apart} apart, and they can’t both fit before ${clock(end < other.end ? end : other.end)}.`;
    }
    default:
      return issue.message;
  }
}

/** How doses already recorded differ from the rules. */
export function explainRecorded(context: Context, issue: ScheduleIssue): string {
  const { day, calendar } = context;
  const { medications, anchors } = subject(context, issue);
  const [medication, other] = medications;
  if (!medication) return issue.message;
  const { name, rules } = medication;
  switch (issue.ruleId) {
    case 'daily-maximum':
      return `${name} allows at most ${doses(rules.dailyMaximum)} a day, but ${anchors.length} are recorded.`;
    case 'clinic-window':
      return `A recorded ${name} dose is outside this day’s hours, ${windowList([day.medicationWindow])}.`;
    case 'medication-window':
      return rules.allowedWindows.length
        ? `A recorded ${name} dose is outside its allowed time, ${windowList(rules.allowedWindows)}.`
        : `A recorded ${name} dose is outside the time allowed when it was recorded.`;
    case 'meeting': {
      const event = anchors.flatMap(({ time }) => calendar.blockingMeeting(time) ?? [])[0];
      return `A recorded ${name} dose was during ${event ?? 'an event'}.`;
    }
    case 'fixed-time':
      return `A recorded ${name} dose was not at its fixed time.`;
    case 'pinned-time':
      return `A recorded ${name} dose was not at its pinned time.`;
    case 'minimum-interval':
      return `Recorded ${name} doses are less than ${duration(rules.minIntervalMinutes ?? 0)} apart.`;
    case 'maximum-interval':
      return `${name} doses are more than ${duration(rules.maxIntervalMinutes ?? 0)} apart.`;
    case 'pair-separation': {
      if (!other) return issue.message;
      const apart = duration(pairMinimum({ medicationId: medication.id, rules }, { medicationId: other.id, rules: other.rules }));
      return `Recorded ${name} and ${other.name} doses are less than ${apart} apart.`;
    }
    default:
      return issue.message;
  }
}
