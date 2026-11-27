import { useHookstate } from '@hookstate/core';
import type { CareRequest } from '@medspread/contracts';
import { Link } from 'react-router';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage, useResource } from '../catalog/resource';
import { RequestList } from './RequestList';

export function StaffRequests({ dashboard = false }: { dashboard?: boolean }) {
  const inbox = useResource<CareRequest[]>('/staff/requests', []);
  const update = useHookstate({ busy: '', failure: '', confirmation: '' });
  const requests = inbox.data.get({ noproxy: true });
  const waiting = dashboard ? requests.filter(({ status }) => status === 'sent').length : 0;
  const visible = dashboard ? requests.filter(({ status }) => status !== 'completed').slice(0, 3) : requests;

  async function advance(request: CareRequest) {
    if (update.busy.get() || request.status === 'completed') return;
    const status = request.status === 'sent' ? 'in-progress' : 'completed';
    update.set({ busy: request.id, failure: '', confirmation: '' });
    try {
      const item = await apiRequest<CareRequest>('/staff/requests/' + encodeURIComponent(request.id), jsonRequest('PUT', { status }));
      inbox.data.set((previous) => previous.map((row) => row.id === item.id ? item : row));
      update.confirmation.set(status === 'completed' ? 'Request marked completed.' : 'Request marked in progress.');
    } catch (error) {
      update.failure.set(errorMessage(error));
    } finally {
      update.busy.set('');
    }
  }

  return <section className="card" aria-label="Assigned requests">
    <div className="page-heading">
      {dashboard && <h2>My requests</h2>}
      <button type="button" className="ml-auto" disabled={inbox.loading.get() || !!update.busy.get()} onClick={() => {
        update.set({ busy: '', failure: '', confirmation: '' });
        inbox.retry();
      }}>Refresh requests</button>
    </div>
    {update.failure.get() && <p className="error" role="alert">{update.failure.get()}</p>}
    {update.confirmation.get() && <p role="status">{update.confirmation.get()}</p>}
    {inbox.loading.get() ? <p role="status">Loading requests…</p>
      : inbox.failure.get() ? <p className="error" role="alert">{inbox.failure.get()} Use Refresh requests to retry.</p>
        : <>
          {dashboard && <p className="mb-2">{waiting} {waiting === 1 ? 'request' : 'requests'} waiting for review.</p>}
          {visible.length ? <RequestList requests={visible} action={(request) =>
            request.status !== 'completed' && <button type="button" disabled={!!update.busy.get()} onClick={() => void advance(request)}>
              {update.busy.get() === request.id ? 'Updating…' : request.status === 'sent' ? 'Mark in progress' : 'Mark completed'}
            </button>} /> : <p className="muted">{dashboard ? 'No open requests.' : 'No requests addressed to you yet.'}</p>}
        </>}
    {dashboard && <Link className="nav-link mt-3" to="/staff/requests">View all requests</Link>}
  </section>;
}
