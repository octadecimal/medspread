import type { EventDetails, FieldError, MeetingInput, Weekday } from '@medspread/contracts';
import { useId, useState } from 'react';

const weekdayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const everyDay: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];
const weekdaysOnly = everyDay.slice(0, 5);

export function meetingWeekdayLabel(weekdays?: readonly Weekday[]) {
  if (!weekdays || weekdays.length === 7) return 'Every day';
  if (weekdays.length === 5 && weekdaysOnly.every((day) => weekdays.includes(day))) return 'Weekdays';
  return weekdays.map((day) => weekdayNames[day - 1]?.slice(0, 3)).join(', ');
}

export function readWeekdays(form: FormData) {
  const selection = form.getAll('weekdays');
  return everyDay.filter((day) => selection.includes(String(day)));
}

export function readMeetingDetails(form: FormData): EventDetails {
  return {
    name: String(form.get('name')),
    startTime: String(form.get('startTime')),
    durationMinutes: Number(form.get('durationMinutes')),
  };
}

export function readMeeting(form: FormData): MeetingInput {
  const weekdays = readWeekdays(form);
  return { ...readMeetingDetails(form), ...(weekdays.length !== 7 ? { weekdays } : {}) };
}

export function MeetingWeekdayFields({ weekdays, errors }: {
  weekdays: readonly Weekday[] | undefined;
  errors: readonly FieldError[] | undefined;
}) {
  const [selected, setSelected] = useState(() => weekdays ?? everyDay);
  const errorId = useId();
  const error = errors?.find(({ field }) => /(?:^|\.)weekdays(?:\.|$)/.test(field))?.message;
  return (
    <fieldset className="rule-group" aria-describedby={error ? errorId : undefined}>
      <legend>Repeats on</legend>
      <div className="actions">
        <button type="button" onClick={() => setSelected(weekdaysOnly)}>Weekdays</button>
        <button type="button" onClick={() => setSelected(everyDay)}>Every day</button>
      </div>
      <div className="flex flex-wrap gap-x-4">
        {everyDay.map((day) => <label className="inline-check" key={day}>
          <input type="checkbox" name="weekdays" value={day} checked={selected.includes(day)}
            onChange={(event) => setSelected(event.target.checked ? [...selected, day] : selected.filter((value) => value !== day))} />
          {weekdayNames[day - 1]}
        </label>)}
      </div>
      {error && <p className="error" id={errorId}>{error}</p>}
    </fieldset>
  );
}
