import { useHookstate } from '@hookstate/core';
import type { CareRequest } from '@medspread/contracts';
import { Link, useSearchParams } from 'react-router';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage } from '../catalog/resource';
import { RequestList } from './RequestList';
import { useRequests } from './request-resource';

const tabs = ['Messages', 'Meal replacements'] as const;
const tabId = (index: number) => 'request-tab-' + index;
const panelId = (index: number) => 'request-panel-' + index;

export function StaffRequests({ dashboard = false }: { dashboard?: boolean }) {
  const inbox = useRequests(dashboard ? '/staff/requests' : '/staff/requests/all');
  const [search, setSearch] = useSearchParams();
  const active = search.get('tab') === 'meals' ? 1 : 0;
  const setActive = (index: number) => setSearch(index === 1 ? { tab: 'meals' } : {}, { replace: true });
  const update = useHookstate({ busy: '', failure: '', confirmation: '' });
  const requests = inbox.data.get({ noproxy: true });
  const waiting = dashboard ? requests?.filter(({ status }) => status === 'sent').length : 0;
  const visible = dashboard ? requests?.filter(({ status }) => status !== 'completed').slice(0, 3)
    : requests?.filter((request) => ('meal' in request) === (active === 1));

  async function advance(request: CareRequest) {
    if (update.busy.get() || request.status === 'completed') return;
    const status = request.status === 'sent' ? 'in-progress' : 'completed';
    update.set({ busy: request.id, failure: '', confirmation: '' });
    try {
      await inbox.write(() => apiRequest<CareRequest>('/staff/requests/' + encodeURIComponent(request.id), jsonRequest('PUT', { status })));
      update.confirmation.set(status === 'completed' ? 'Request marked completed.' : 'Request marked in progress.');
    } catch (error) {
      update.failure.set(errorMessage(error));
    } finally {
      update.busy.set('');
    }
  }

  const content = <>
    {inbox.loading.get() && <p role="status">{requests ? 'Refreshing requests…' : 'Loading requests…'}</p>}
    {inbox.failure.get() && <p className="error" role="alert">{inbox.failure.get()} Use Refresh requests to retry.</p>}
    {visible && <>
        {dashboard && <p className="mb-2">{waiting} {waiting === 1 ? 'request' : 'requests'} waiting for review.</p>}
        {visible.length ? <RequestList requests={visible} label={dashboard || active === 0 ? 'Assigned requests' : 'Meal replacement requests'}
          action={(request) => request.status !== 'completed' &&
            <button type="button" disabled={!!update.busy.get()} onClick={() => void advance(request)}>
              {update.busy.get() === request.id ? 'Updating…' : request.status === 'sent' ? 'Mark in progress' : 'Mark completed'}
            </button>} /> : <p className="muted">
          {dashboard ? 'No open requests.' : active === 1 ? 'No meal replacement requests yet.' : 'No requests addressed to you yet.'}
        </p>}
    </>}
  </>;

  return <section className="card" aria-label={dashboard ? 'Assigned requests' : 'Staff requests'}>
    <div className="page-heading">
      {dashboard ? <h2>My requests</h2> : <div className="tabs" role="tablist" aria-label="Request types">
        {tabs.map((tab, index) => <button key={tab} id={tabId(index)} type="button" role="tab"
          aria-selected={index === active} aria-controls={panelId(index)} tabIndex={index === active ? 0 : -1}
          onClick={() => setActive(index)} onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case 'ArrowLeft':
              case 'ArrowRight': next = 1 - index; break;
              case 'Home': next = 0; break;
              case 'End': next = tabs.length - 1; break;
              default: return;
            }
            event.preventDefault();
            setActive(next);
            document.getElementById(tabId(next))?.focus();
          }}>{tab}</button>)}
      </div>}
      <button type="button" className="ml-auto" disabled={inbox.loading.get() || !!update.busy.get()} onClick={() => {
        update.set({ busy: '', failure: '', confirmation: '' });
        inbox.retry();
      }}>Refresh requests</button>
    </div>
    {update.failure.get() && <p className="error" role="alert">{update.failure.get()}</p>}
    {update.confirmation.get() && <p role="status">{update.confirmation.get()}</p>}
    {dashboard ? content : tabs.map((tab, index) =>
      <div key={tab} id={panelId(index)} role="tabpanel" aria-labelledby={tabId(index)} hidden={active !== index} tabIndex={0}>
        {active === index && content}
      </div>)}
    {dashboard && <Link className="nav-link mt-3" to="/staff/requests">View all requests</Link>}
  </section>;
}
