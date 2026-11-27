import type { CareRequest, RequestStatus } from '@medspread/contracts';
import type { ReactNode } from 'react';

const statusLabels: Record<RequestStatus, string> = {
  sent: 'Sent',
  'in-progress': 'In progress',
  completed: 'Completed',
};
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export function RequestList({ requests, action }: { requests: readonly CareRequest[]; action?: (request: CareRequest) => ReactNode }) {
  return <ul className="daily-list requests-list" aria-label={action ? 'Assigned requests' : 'Request history'}>
    {requests.map((request) => (
      <li key={request.id}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          {action ? <strong>{request.patientName}</strong> : <div>
            <strong>{request.recipient.name}</strong>
            <p className="muted">{request.recipient.jobTitle}</p>
          </div>}
          <span className="status-tag" data-status={request.status}>{statusLabels[request.status]}</span>
        </div>
        <p className="whitespace-pre-wrap">{request.message}</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <time className="muted" dateTime={request.createdAt}>{dateFormat.format(new Date(request.createdAt))}</time>
          {action?.(request)}
        </div>
      </li>
    ))}
  </ul>;
}
