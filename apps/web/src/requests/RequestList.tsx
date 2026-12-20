import type { CareRequest, RequestStatus, VisitationRequest, VisitorRequest, VisitorRequestInput } from '@medspread/contracts';
import { Temporal } from '@js-temporal/polyfill';
import type { ReactNode } from 'react';

const requestStatusLabels: Record<RequestStatus, string> = {
  sent: 'Sent',
  'in-progress': 'In progress',
  completed: 'Completed',
  approved: 'Approved',
  rejected: 'Rejected',
};
export const requestStatusLabel = (status: RequestStatus, visitor: boolean) =>
  visitor && status === 'sent' ? 'Pending approval' : requestStatusLabels[status];
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const requestRowId = (id: string) => 'request-' + id;
export const visitationRowId = (id: string) => 'visitation-' + id;

export function groupRequests(requests: readonly CareRequest[]) {
  const groups: (Exclude<CareRequest, VisitorRequest> | VisitationRequest)[] = [];
  const batches = new Map<string, VisitationRequest>();
  for (const request of requests) {
    if (!('visitorName' in request)) {
      groups.push(request);
      continue;
    }
    const { parentId, patientName, createdAt } = request;
    let batch = batches.get(parentId);
    if (!batch) {
      batch = { id: parentId, patientName, createdAt, visitors: [] };
      batches.set(parentId, batch);
      groups.push(batch);
    }
    batch.visitors.push(request);
  }
  for (const batch of batches.values()) batch.visitors.sort((a, b) => a.position - b.position);
  return groups;
}

export function visitationSummary(visitors: readonly Pick<VisitorRequest, 'status'>[]) {
  const approved = visitors.filter(({ status }) => status === 'approved').length;
  const rejected = visitors.filter(({ status }) => status === 'rejected').length;
  if (!rejected) return approved + ' of ' + visitors.length + ' approved';
  const pending = visitors.length - approved - rejected;
  return approved + ' approved · ' + rejected + ' rejected' + (pending ? ' · ' + pending + ' pending' : '');
}

export function VisitorDetails({ visitor }: { visitor: VisitorRequestInput }) {
  return <p className="muted wrap-anywhere">Relation · {visitor.relation} · Over 18 · {visitor.over18 ? 'Yes' : 'No'}</p>;
}

type RequestAction = (request: CareRequest) => ReactNode;

function VisitationRow({ batch, action }: { batch: VisitationRequest; action: RequestAction | undefined }) {
  return <li id={action ? visitationRowId(batch.id) : undefined} tabIndex={action ? -1 : undefined}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <strong>{action ? batch.patientName : 'Visitation request'}</strong>
      <span className="status-tag">{visitationSummary(batch.visitors)}</span>
    </div>
    <ul className="visitors-list" aria-label="Visitors">
      {batch.visitors.map((visitor) => <li key={visitor.id} className="visitor-row"
        id={action ? requestRowId(visitor.id) : undefined} tabIndex={action ? -1 : undefined}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <strong className="wrap-anywhere">{visitor.visitorName}</strong>
          <span className="status-tag" data-status={visitor.status}>{requestStatusLabel(visitor.status, true)}</span>
        </div>
        <VisitorDetails visitor={visitor} />
        {action?.(visitor)}
      </li>)}
    </ul>
    <time className="muted" dateTime={batch.createdAt}>{dateFormat.format(new Date(batch.createdAt))}</time>
  </li>;
}

export function RequestList({ requests, action, label = 'Request history' }: {
  requests: readonly CareRequest[]; action?: RequestAction; label?: string;
}) {
  return <ul className="daily-list requests-list" aria-label={label}>
    {groupRequests(requests).map((request) => 'visitors' in request ? <VisitationRow key={request.id} batch={request} action={action} /> : (
      <li key={request.id} id={action ? requestRowId(request.id) : undefined} tabIndex={action ? -1 : undefined}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          {action ? <strong>{request.patientName}</strong> : 'meal' in request ? <strong>Meal replacement</strong> : <div>
            <strong>{request.recipient.name}</strong>
            <p className="muted">{request.recipient.jobTitle}</p>
          </div>}
          <span className="status-tag" data-status={request.status}>{requestStatusLabel(request.status, false)}</span>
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
