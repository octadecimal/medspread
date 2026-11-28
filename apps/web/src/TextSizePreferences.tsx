const storageKey = 'medspread:text-size';
const sizes = [
  ['small', 'Small'],
  ['medium', 'Medium'],
  ['large', 'Large'],
] as const;

export function applySavedTextSize() {
  let saved: string | null = null;
  try {
    saved = localStorage.getItem(storageKey);
  } catch {
    // Storage can be disabled by browser settings.
  }
  const savedSize = sizes.find(([value]) => value === saved)?.[0];
  document.documentElement.dataset.textSize = savedSize ?? (window.matchMedia('(pointer: coarse)').matches ? 'medium' : 'small');
}

export function TextSizePreferences() {
  const root = document.documentElement;
  return <div className="card">
    <fieldset>
      <legend>Text size</legend>
      <div className="flex flex-wrap gap-x-5">
        {sizes.map(([value, label]) => (
          <label key={value} className="flex min-h-11 cursor-pointer items-center gap-2">
            <input type="radio" name="text-size" value={value} className="size-4 min-h-0 shrink-0 p-0 accent-blue-700"
              defaultChecked={root.dataset.textSize === value} onChange={() => {
                root.dataset.textSize = value;
                try {
                  localStorage.setItem(storageKey, value);
                } catch {
                  // The selected size still applies to this page.
                }
              }} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  </div>;
}
