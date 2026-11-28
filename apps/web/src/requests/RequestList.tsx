import type { CareRequest, RequestStatus } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import type { ReactNode } from 'react';

export const requestStatusLabels: Record<RequestStatus, string> = {
  sent: 'Sent',
  'in-progress': 'In progress',
  completed: 'Completed',
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const requestRowId = (id: string) => 'request-' + id;

export function RequestList({ requests, action, label = 'Request history' }: {
  requests: readonly CareRequest[]; action?: (request: CareRequest) => ReactNode; label?: string;
}) {
  return <ul className="daily-list requests-list" aria-label={label}>
    {requests.map((request) => (
      <li key={request.id} id={action ? requestRowId(request.id) : undefined} tabIndex={action ? -1 : undefined}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          {action ? <strong>{request.patientName}</strong> : 'meal' in request ? <strong>Meal replacement</strong> : <div>
            <strong>{request.recipient.name}</strong>
            <p className="muted">{request.recipient.jobTitle}</p>
          </div>}
          <span className="status-tag" data-status={request.status}>{requestStatusLabels[request.status]}</span>
        </div>
        {'meal' in request ? <>
          <p><strong>{request.meal}</strong> <time dateTime={request.mealDate}>
            {Temporal.PlainDate.from(request.mealDate).toLocaleString(undefined, { dateStyle: 'medium' })}
          </time></p>
          {request.notes && <p className="whitespace-pre-wrap">{request.notes}</p>}
        </> : <p className="request-message whitespace-pre-wrap">{request.message}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <time className="muted" dateTime={request.createdAt}>{dateFormat.format(new Date(request.createdAt))}</time>
          {action?.(request)}
        </div>
      </li>
    ))}
  </ul>;
}
