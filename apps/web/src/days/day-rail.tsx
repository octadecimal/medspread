import type { DoseStatus } from '@medspread/contracts';
import type { ComponentPropsWithRef, ReactNode } from 'react';

export type DayNode = DoseStatus | 'event' | 'overdue';

export function doseNode(status: DoseStatus, when: number, now: number): DayNode {
  return status === 'pending' && when < now ? 'overdue' : status;
}

export interface RailEntry {
  key: string;
  when: number;
  time: string;
  node: DayNode;
  body: ReactNode;
  actions?: ReactNode;
  rowProps?: Pick<ComponentPropsWithRef<'li'>, 'aria-label' | 'aria-labelledby' | 'aria-describedby' | 'tabIndex' | 'ref'>;
}

export function DayRail({ entries, now, nowLabel }: {
  entries: RailEntry[]; now: number; nowLabel?: string | undefined;
}) {
  const rows = [...entries].sort((a, b) => a.when - b.when);
  const items = rows.map(({ key, when, time, node, body, actions, rowProps }) =>
    <li {...rowProps} key={key} className="rail-row" data-node={node} data-past={when < now}>
      <strong className="timeline-slot-heading">{time}</strong>
      <span className="rail-track" aria-hidden="true"><span className="rail-node">
        {node === 'given' ? '✓' : node === 'missed' ? '×' : node === 'refused' ? '−'
          : node === 'overdue' || node === 'delayed' ? '!' : ''}
      </span></span>
      <div className="rail-body">{body}</div>
      {actions && <div className="rail-actions">{actions}</div>}
    </li>);
  if (nowLabel) {
    const next = rows.findIndex(({ when }) => when >= now);
    items.splice(next < 0 ? items.length : next, 0,
      <li key="now" className="rail-now"><b>Now · {nowLabel}</b><hr /></li>);
  }
  return <ol className="day-rail">{items}</ol>;
}
