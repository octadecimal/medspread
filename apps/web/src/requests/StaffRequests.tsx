import { useHookstate } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { CareRequest, MealReplacementInput, ReplacementMeal, RequestStatus } from '@medspread/contracts';
import { useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { apiRequest, jsonRequest } from '../api';
import { errorMessage } from '../catalog/resource';
import { RequestList, requestRowId, visitationRowId } from './RequestList';
import { useRequests } from './request-resource';

const tabs = [
  { name: 'Messages', value: 'messages', label: 'Assigned requests', subject: 'requests addressed to you' },
  { name: 'Meal replacements', value: 'meals', label: 'Meal replacement requests', subject: 'meal replacement requests' },
  { name: 'Visitors', value: 'visitors', label: 'Visitation requests', subject: 'visitation requests' },
] as const;
const tabId = (index: number) => 'request-tab-' + index;
const panelId = (index: number) => 'request-panel-' + index;

function MealPrep({ requests }: { requests: readonly CareRequest[] }) {
  type MealRequest = Extract<CareRequest, MealReplacementInput>;
  const byDate = new Map<string, Map<ReplacementMeal, MealRequest[]>>();
  for (const request of requests) {
    if (!('meal' in request) || request.status === 'completed') continue;
    const { mealDate, meal } = request;
    const dishes = byDate.get(mealDate) ?? new Map<ReplacementMeal, MealRequest[]>();
    const items = dishes.get(meal) ?? [];
    items.push(request);
    dishes.set(meal, items);
    byDate.set(mealDate, dishes);
  }

  return <section className="staff-meal-prep mb-3 rounded-md border border-slate-200 bg-slate-50 p-3" aria-labelledby="meal-prep-heading">
    <h2 id="meal-prep-heading">Meal prep</h2>
    {byDate.size ? [...byDate].sort(([a], [b]) => a.localeCompare(b)).map(([date, dishes]) => <div key={date} className="mt-3">
      <h3><time dateTime={date}>{Temporal.PlainDate.from(date).toLocaleString(undefined, { dateStyle: 'medium' })}</time></h3>
      {[...dishes].map(([meal, items]) => <details key={meal} className="py-1">
        <summary className="cursor-pointer font-semibold">{items.length} × {meal}</summary>
        <ul className="ml-5 list-disc wrap-anywhere">
          {items.map(({ id, patientName, notes }) => <li key={id}>
            {patientName}
            {notes && <p className="muted whitespace-pre-wrap">{notes}</p>}
          </li>)}
        </ul>
      </details>)}
    </div>) : <p className="muted">No open meal replacement requests.</p>}
  </section>;
}

type Inbox = ReturnType<typeof useRequests>;

export function StaffRequests({ dashboard = false, assigned, enabled = true }: { dashboard?: boolean; assigned?: Inbox; enabled?: boolean }) {
  return dashboard && assigned ? <RequestPanel dashboard inbox={assigned} />
    : <StandaloneRequests dashboard={dashboard} enabled={enabled} />;
}

function StandaloneRequests({ dashboard, enabled }: { dashboard: boolean; enabled: boolean }) {
  const inbox = useRequests(dashboard ? '/staff/requests' : '/staff/requests/all', enabled);
  return <RequestPanel dashboard={dashboard} inbox={inbox} />;
}

function RequestPanel({ dashboard, inbox }: { dashboard: boolean; inbox: Inbox }) {
  const { hash, key } = useLocation();
  const navigate = useNavigate();
  const [search] = useSearchParams();
  const currentLocation = useRef({ key, dismissed: false });
  if (currentLocation.current.key !== key) currentLocation.current = { key, dismissed: false };
  const active = Math.max(0, tabs.findIndex(({ value }) => value === search.get('tab')));
  const activeTab = tabs[active] ?? tabs[0];
  const show = useRef<HTMLSelectElement>(null);
  const update = useHookstate({ busy: '', failure: '', confirmation: '', completedTab: -1 });
  const requests = inbox.data.get({ noproxy: true });
  const { dismissed } = currentLocation.current;
  const anchor = dismissed ? '' : hash.slice(1);
  const tabRequests = dashboard ? undefined : requests?.filter((request) =>
    ('visitorName' in request ? 'visitors' : 'meal' in request ? 'meals' : 'messages') === activeTab.value);
  const target = anchor ? tabRequests?.find((request) => requestRowId(request.id) === anchor ||
    ('visitorName' in request && visitationRowId(request.parentId) === anchor)) : undefined;
  const completed = !dismissed && (target && activeTab.value !== 'visitors'
    ? target.status === 'completed' : search.get('status') === 'completed');
  function setView(index: number, showCompleted: boolean) {
    const params = new URLSearchParams(search);
    if (index === 0) params.delete('tab');
    else params.set('tab', tabs[index]!.value);
    if (showCompleted) params.set('status', 'completed');
    else params.delete('status');
    void navigate({ search: params.toString(), hash: '' }, { replace: true });
  }
  const waiting = dashboard ? requests?.filter(({ status }) => status === 'sent').length : 0;
  const visible = dashboard ? requests?.filter(({ status }) => status !== 'completed').slice(0, 3)
    : tabRequests?.filter(({ status }) => activeTab.value === 'visitors' || (status === 'completed') === completed);
  if (!dashboard && activeTab.value === 'messages') {
    visible?.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  }
  const focused = !!target;
  useEffect(() => {
    if (focused) document.getElementById(anchor)?.focus();
  }, [anchor, focused, key]);

  async function saveStatus(request: CareRequest, status: Exclude<RequestStatus, 'sent'>) {
    if (update.busy.get()) return;
    const completing = !dashboard && status === 'completed';
    const row = document.getElementById(requestRowId(request.id));
    if ('visitorName' in request || (completing && row?.contains(document.activeElement))) row?.focus();
    update.set({ busy: request.id, failure: '', confirmation: '', completedTab: -1 });
    try {
      const saved = await inbox.write(() => apiRequest<CareRequest>('/staff/requests/' + encodeURIComponent(request.id), jsonRequest('PUT', { status })));
      if (completing && key === currentLocation.current.key && anchor === requestRowId(request.id)) {
        currentLocation.current.dismissed = true;
        setView(active, false);
      }
      if (completing && row?.contains(document.activeElement)) show.current?.focus();
      if (completing || 'visitorName' in saved) {
        const rows = inbox.data.get({ noproxy: true });
        if (rows) inbox.replace(rows.map((row) => row.id === saved.id ? saved : row));
      }
      update.confirmation.set(status === 'approved' ? 'Visitor approved.' : status === 'rejected' ? 'Visitor rejected.'
        : status === 'completed' ? 'Request marked completed.' : 'Request marked in progress.');
      if (completing) update.completedTab.set(active);
    } catch (error) {
      update.failure.set(errorMessage(error));
    } finally {
      update.busy.set('');
    }
  }

  function requestAction(request: CareRequest) {
    const busy = update.busy.get();
    if ('visitorName' in request) {
      return request.status === 'sent' && <div className="actions">
        <button type="button" disabled={!!busy} aria-label={'Approve ' + request.visitorName}
          onClick={() => void saveStatus(request, 'approved')}>Approve</button>
        <button className="text-red-800" type="button" disabled={!!busy} aria-label={'Reject ' + request.visitorName}
          onClick={() => void saveStatus(request, 'rejected')}>Reject</button>
        {busy === request.id && <span role="status">Updating…</span>}
      </div>;
    }
    const next = request.status === 'sent' ? 'in-progress' : 'completed';
    return request.status !== 'completed' &&
      <button type="button" disabled={!!busy} onClick={() => void saveStatus(request, next)}>
        {busy === request.id ? 'Updating…' : next === 'in-progress' ? 'Mark in progress' : 'Mark completed'}
      </button>;
  }

  const content = <>
    {inbox.loading.get() && <p role="status">{requests ? 'Refreshing requests…' : 'Loading requests…'}</p>}
    {inbox.failure.get() && <p className="error" role="alert">{inbox.failure.get()} Use Refresh requests to retry.</p>}
    {visible && <>
        {dashboard && <p className="mb-2">{waiting} {waiting === 1 ? 'request' : 'requests'} waiting for review.</p>}
        {!dashboard && active === 1 && !completed && <MealPrep requests={visible} />}
        {visible.length ? <RequestList requests={visible} label={dashboard ? 'Assigned requests' : activeTab.label}
          action={requestAction} /> : <p className="muted">
          {dashboard ? 'No open requests.' : `No ${activeTab.value === 'visitors' ? '' : completed ? 'completed ' : 'open '}${activeTab.subject} yet.`}
        </p>}
    </>}
  </>;

  return <section className={dashboard ? 'card' : 'staff-requests'} aria-label={dashboard ? 'Assigned requests' : 'Staff requests'}>
    <div className="page-heading">
      {dashboard ? <h2>My requests</h2> : <div className="tabs" role="tablist" aria-label="Request types">
        {tabs.map(({ name }, index) => <button key={name} id={tabId(index)} type="button" role="tab"
          aria-selected={index === active} aria-controls={panelId(index)} tabIndex={index === active ? 0 : -1}
          onClick={() => setView(index, completed)} onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
              case 'ArrowRight': next = (index + 1) % tabs.length; break;
              case 'Home': next = 0; break;
              case 'End': next = tabs.length - 1; break;
              default: return;
            }
            event.preventDefault();
            setView(next, completed);
            document.getElementById(tabId(next))?.focus();
          }}>{name}</button>)}
      </div>}
      <button type="button" className={dashboard ? 'ml-auto' : 'staff-requests-refresh'} disabled={inbox.loading.get() || !!update.busy.get()} onClick={() => {
        update.set({ busy: '', failure: '', confirmation: '', completedTab: -1 });
        inbox.retry();
      }}>{!dashboard && <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M20 11a8 8 0 1 0 2.3 5.7" />
        <path d="M20 4v7h-7" />
      </svg>}Refresh requests</button>
    </div>
    {!dashboard && activeTab.value !== 'visitors' && <label className="mb-3 flex items-center gap-2">
      Show <select className="w-auto" ref={show} value={completed ? 'completed' : 'open'} onChange={(event) => setView(active, event.target.value === 'completed')}>
        <option value="open">Open</option>
        <option value="completed">Completed</option>
      </select>
    </label>}
    {update.failure.get() && <p className="error" role="alert">{update.failure.get()}</p>}
    {update.confirmation.get() && <p role="status">{update.confirmation.get()}</p>}
    {!dashboard && !completed && update.completedTab.get() === active &&
      <button type="button" className="mb-3" onClick={() => {
        show.current?.focus();
        setView(active, true);
      }}>View completed</button>}
    {dashboard ? content : tabs.map(({ name }, index) =>
      <div key={name} id={panelId(index)} role="tabpanel" aria-labelledby={tabId(index)} hidden={active !== index} tabIndex={0}>
        {active === index && content}
      </div>)}
    {dashboard && <Link className="nav-link mt-3" to="/staff/requests">View all requests</Link>}
  </section>;
}
