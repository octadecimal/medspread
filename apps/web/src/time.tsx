import { useState } from 'react';
import type { LocalWindow } from '@medspread/contracts';

export function formatTime(time: string) {
  const hour = Number(time.slice(0, 2));
  return (hour % 12 || 12) + time.slice(2) + (hour < 12 ? ' AM' : ' PM');
}

// Elapsed or remaining time in whole minutes. Callers choose how to round and what to say at zero.
export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return [hours && hours + ' h', rest && rest + ' min'].filter(Boolean).join(' ') || '<1 min';
}

export function formatWindow({ start, end }: Readonly<LocalWindow>) {
  return formatTime(start) + ' – ' + formatTime(end);
}

const digits = /^\d{1,2}$/;

interface TimeParts {
  hour: string;
  minute: string;
  period: string;
  precision: string;
}

function canonicalTime({ hour, minute, period, precision }: TimeParts, minuteStep: number) {
  const hours = Number(hour);
  const minutes = Number(minute);
  if (!digits.test(hour) || hours < 1 || hours > 12 || !digits.test(minute)
    || minutes > 59 || minutes % minuteStep || !period) return '';
  return String(hours % 12 + (period === 'PM' ? 12 : 0)).padStart(2, '0') + ':' + minute.padStart(2, '0') + precision;
}

export function TimeField({ label, name, defaultValue, required = false, step = 60, onChange }: {
  label: string; name?: string; defaultValue?: string | undefined; required?: boolean; step?: number; onChange?: (value: string) => void;
}) {
  const [draft, setDraft] = useState<TimeParts>(() => {
    if (!defaultValue) return { hour: '', minute: '', period: '', precision: '' };
    const hour = Number(defaultValue.slice(0, 2));
    return {
      hour: String(hour % 12 || 12), minute: defaultValue.slice(3, 5), period: hour < 12 ? 'AM' : 'PM',
      precision: step < 60 ? defaultValue.slice(5) : '',
    };
  });
  const minuteStep = step === 1800 ? 30 : 1;
  const needsAllParts = required || Boolean(draft.hour || draft.minute || draft.period);

  function edit(part: 'hour' | 'minute' | 'period', value: string) {
    if (draft[part] === value) return;
    const next = { ...draft, [part]: value, precision: '' };
    setDraft(next);
    onChange?.(canonicalTime(next, minuteStep));
  }

  return <fieldset className="time-field">
    <legend>{label}</legend>
    <div className="time-segments">
      <input aria-label={label + ' hour'} type="number" min={1} max={12} required={needsAllParts}
        value={draft.hour} placeholder="H" onFocus={(event) => event.currentTarget.select()}
        ref={(input) => input?.setCustomValidity(draft.hour && !digits.test(draft.hour) ? 'Enter a whole hour from 1 to 12.' : '')}
        onChange={(event) => edit('hour', event.target.value)} />
      <span aria-hidden="true">:</span>
      <input aria-label={label + ' minute'} type="number" min={0} max={59} step={minuteStep} required={needsAllParts}
        value={draft.minute} placeholder="MM" onFocus={(event) => event.currentTarget.select()}
        ref={(input) => input?.setCustomValidity(draft.minute && !digits.test(draft.minute) ? 'Enter a whole minute from 0 to 59.' : '')}
        onChange={(event) => edit('minute', event.target.value)}
        onBlur={() => { if (digits.test(draft.minute)) setDraft({ ...draft, minute: draft.minute.padStart(2, '0') }); }} />
      <select aria-label={label + ' AM/PM'} required={needsAllParts} value={draft.period}
        onKeyDown={(event) => {
          const key = event.key.toLowerCase();
          if (event.altKey || event.ctrlKey || event.metaKey || (key !== 'a' && key !== 'p')) return;
          event.preventDefault();
          edit('period', key === 'a' ? 'AM' : 'PM');
        }}
        onChange={(event) => edit('period', event.target.value)}>
        <option value="">AM/PM</option>
        <option>AM</option>
        <option>PM</option>
      </select>
      {name && <input type="hidden" name={name} value={canonicalTime(draft, minuteStep)} />}
    </div>
  </fieldset>;
}
