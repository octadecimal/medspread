import { useId, type ComponentPropsWithoutRef } from 'react';
import type { FieldError } from '@medspread/contracts';
import { TimeField } from '../time';

export function fieldMessages(errors: readonly FieldError[] | undefined, path: string, includeChildren = false) {
  return (errors ?? []).filter(({ field }) => field === path || field.endsWith('.' + path)
    || (includeChildren && (field.startsWith(path + '.') || field.includes('.' + path + '.'))))
    .map(({ message }) => message);
}

export function useFieldFeedback(messages: readonly string[]) {
  const id = useId();
  return {
    description: messages.length ? id : undefined,
    content: messages.length > 0 && <p id={id} className="field-error">{messages.join(' ')}</p>,
  };
}

export function EditorTimeField({ messages, ...props }: ComponentPropsWithoutRef<typeof TimeField> & {
  messages: readonly string[];
}) {
  const { description, content } = useFieldFeedback(messages);
  return <div role={description ? 'group' : undefined} aria-label={description ? props.label + ' validation' : undefined}
    aria-describedby={description} className={description ? 'invalid-time-field' : undefined}>
    <TimeField {...props} />
    {content}
  </div>;
}

export function EditorInput({ label, name, errors, messages = fieldMessages(errors, name), className, 'aria-describedby': description, ...props }:
  ComponentPropsWithoutRef<'input'> & { label: string; name: string; errors?: readonly FieldError[] | undefined; messages?: readonly string[] }) {
  const id = useId();
  const { description: errorId, content } = useFieldFeedback(messages);

  return <div className={className}>
    <label htmlFor={id}>{label}</label>
    <input id={id} name={name} {...props} aria-invalid={errorId ? true : undefined}
      aria-describedby={errorId ? [description, errorId].filter(Boolean).join(' ') : description} />
    {content}
  </div>;
}
