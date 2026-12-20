import { createContext, useContext, useLayoutEffect, useState } from 'react';

const storageKey = 'medspread:text-size';
const sizes = [
  ['small', 'Small'],
  ['medium', 'Medium'],
  ['large', 'Large'],
] as const;

type Size = typeof sizes[number][0];
export const TextSize = createContext<{ size: Size; select(value: Size): void } | null>(null);

function savedTextSize() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    // Storage can be disabled by browser settings.
  }
  return sizes.find(([value]) => value === saved)?.[0];
}

export function applySavedTextSize() {
  document.documentElement.dataset.textSize = savedTextSize() ?? 'small';
}

export function useTextSize(patient: boolean) {
  const [choice, setChoice] = useState(savedTextSize);
  const size = choice ?? (patient ? 'medium' : 'small');
  useLayoutEffect(() => { document.documentElement.dataset.textSize = size; }, [size]);
  return { size, select(value: Size) {
    setChoice(value);
    try {
      localStorage.setItem(storageKey, value);
    } catch {
      // The device choice survives role changes within this app instance.
    }
  } };
}

export function TextSizePreferences() {
  const preference = useContext(TextSize);
  return <div className="card">
    <fieldset>
      <legend>Text size</legend>
      <div className="flex flex-wrap gap-x-5">
        {sizes.map(([value, label]) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="text-size" value={value} className="size-4 min-h-0 shrink-0 p-0"
              checked={preference?.size === value} onChange={() => preference?.select(value)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  </div>;
}
