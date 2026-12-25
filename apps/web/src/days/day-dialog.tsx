import { useLayoutEffect, useRef, type ReactNode } from 'react';

export type DialogTrigger = { trigger: HTMLElement };

export function DayDialog({ title, trigger, close, busy = false, restoreTrigger, returnFocusId = 'dose-checklist-heading', keepScroll = false, children }: DialogTrigger & {
  title: string; close: () => void; busy?: boolean; restoreTrigger?: () => boolean; returnFocusId?: string | undefined; keepScroll?: boolean | undefined; children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => {
      node.close();
      if ((restoreTrigger?.() ?? true) && trigger.isConnected && !trigger.matches(':disabled')) trigger.focus();
      else document.getElementById(returnFocusId)?.focus({ preventScroll: keepScroll });
    };
  }, [trigger, restoreTrigger, returnFocusId, keepScroll]);
  useLayoutEffect(() => { heading.current?.focus(); }, [title]);
  return <dialog ref={dialog} className="day-dialog" aria-labelledby="day-dialog-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}>
    <div className="page-heading">
      <h2 ref={heading} id="day-dialog-title" tabIndex={-1}>{title}</h2>
      <button type="button" className="ghost" disabled={busy} onClick={close}>Close</button>
    </div>
    {children}
  </dialog>;
}
