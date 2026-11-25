import { useState } from 'react';
import type { LocalWindow } from '@medspread/contracts';

export function formatTime(time: string) {
  const hour = Number(time.slice(0, 2));
  return (hour % 12 || 12) + time.slice(2) + (hour < 12 ? ' AM' : ' PM');
}

export function formatWindow({ start, end }: Readonly<LocalWindow>) {
  return formatTime(start) + ' – ' + formatTime(end);
}

function parseTime(value: string, step: number) {
  const match = /^(0?[1-9]|1[0-2]):([0-5]\d)(?::([0-5]\d)(\.\d{1,3})?)?\s+(AM|PM)$/i.exec(value.trim());
  if (!match) return '';
  const [, hour = '', minute = '', second, fraction = '', period] = match;
  if (second && step >= 60) return '';
  const hours = Number(hour) % 12 + (period?.toUpperCase() === 'PM' ? 12 : 0);
  if (step >= 60 && (hours * 3600 + Number(minute) * 60) % step !== 0) return '';
  const time = String(hours).padStart(2, '0') + ':' + minute;
  return second ? time + ':' + second + fraction : time;
}

export function TimeField({ label, name, defaultValue, required = false, step = 60, onChange }: {
  label: string; name?: string; defaultValue?: string; required?: boolean; step?: number; onChange?: (value: string) => void;
}) {
  const [draft, setDraft] = useState(() => defaultValue ? formatTime(defaultValue) : '');
  const canonical = parseTime(draft, step);
  return <>
    <label>{label}
      <input type="text" required={required} value={draft} placeholder="11:30 AM"
        ref={(input) => input?.setCustomValidity(draft && !canonical
          ? step === 1800 ? 'Choose a half-hour time such as 11:00 AM or 11:30 AM.' : 'Enter a time such as 11:30 AM.'
          : '')}
        onChange={(event) => {
          const value = event.target.value;
          setDraft(value);
          onChange?.(parseTime(value, step));
        }}
        onBlur={() => { if (canonical) setDraft(formatTime(canonical)); }} />
    </label>
    {name && <input type="hidden" name={name} value={canonical} />}
  </>;
}
