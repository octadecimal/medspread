import { useId, type ComponentPropsWithoutRef } from 'react';
import type { FieldError } from '@medspread/contracts';

export function EditorInput({ label, name, errors, className, 'aria-describedby': description, ...props }:
  ComponentPropsWithoutRef<'input'> & { label: string; name: string; errors?: readonly FieldError[] }) {
  const id = useId();
  const errorId = id + '-error';
  const error = errors?.find(({ field }) => field.split('.').at(-1) === name)?.message;

  return <div className={className}>
    <label htmlFor={id}>{label}</label>
    <input id={id} name={name} {...props} aria-invalid={error ? true : undefined}
      aria-describedby={error ? [description, errorId].filter(Boolean).join(' ') : description} />
    {error && <p id={errorId} className="field-error">{error}</p>}
  </div>;
}
