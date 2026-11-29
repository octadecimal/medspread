import type { CareRequest, VisitorRequest } from '@medspread/contracts';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { StaffRequests } from './StaffRequests';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows staff messages from oldest to newest', async () => {
  vi.stubGlobal('EventSource', undefined);
  const message = {
    patientName: 'Message Patient', status: 'sent',
    recipient: { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' },
  } as const;
  const requests: CareRequest[] = [
    { ...message, id: 'newer', message: 'Second message', createdAt: '2026-11-28T12:00:00.000Z' },
    { ...message, id: 'older', message: 'First message', createdAt: '2026-11-27T12:00:00.000Z' },
    { ...message, id: 'finished', status: 'completed', message: 'Finished message', createdAt: '2026-11-26T12:00:00.000Z' },
  ];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json(requests)));

  render(<MemoryRouter initialEntries={['/staff/requests']}><StaffRequests /></MemoryRouter>);
  const list = await screen.findByRole('list', { name: 'Assigned requests' });
  const rows = within(list).getAllByRole('listitem');
  expect(rows).toHaveLength(2);
  const [first, second] = rows;
  expect(within(first!).getByText('First message')).toBeTruthy();
  expect(within(second!).getByText('Second message')).toBeTruthy();
});

it.each([
  ['/staff/requests#request-finished', true],
  ['/staff/requests?status=completed#request-missing', false],
])('shows completed requests from %s and keeps the chosen view across tabs', async (url, focusRow) => {
  vi.stubGlobal('EventSource', undefined);
  const request: CareRequest = {
    id: 'finished', patientName: 'Finished Patient', status: 'completed', message: 'Finished message',
    recipient: { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' }, createdAt: '2026-11-27T12:00:00Z',
  };
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json([request])));
  function Location() {
    const { search, hash } = useLocation();
    return <output data-testid="location">{search + hash}</output>;
  }

  render(<MemoryRouter initialEntries={[url]}><StaffRequests /><Location /></MemoryRouter>);
  const row = (await screen.findByText('Finished message')).closest('li');
  expect(document.activeElement === row).toBe(focusRow);
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Show' }).value).toBe('completed');
  fireEvent.click(screen.getByRole('tab', { name: 'Meal replacements' }));
  expect(Object.fromEntries(new URLSearchParams(screen.getByTestId('location').textContent))).toEqual({ tab: 'meals', status: 'completed' });
  expect(screen.queryByRole('region', { name: 'Meal prep' })).toBeNull();
  fireEvent.click(screen.getByRole('tab', { name: 'Messages' }));
  expect(screen.getByText('Finished message')).toBeTruthy();
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'open' } });
  expect(screen.queryByText('Finished message')).toBeNull();
  expect(screen.getByTestId('location').textContent).toBe('');
});

it('rolls up open meal replacements by requested date and dish and updates after completion', async () => {
  vi.stubGlobal('EventSource', undefined);
  const base = { mealDate: '2026-11-29', meal: 'Hamburger', status: 'sent', notes: '', createdAt: '2026-11-27T12:00:00Z' } as const;
  let requests: Exclude<CareRequest, VisitorRequest>[] = [
    { ...base, id: 'later', patientName: 'Later Patient', mealDate: '2026-11-30' },
    { ...base, id: 'sent', patientName: 'Sent Patient' },
    { ...base, id: 'in-progress', patientName: 'In Progress Patient', status: 'in-progress', notes: 'No onions' },
    { ...base, id: 'completed', patientName: 'Completed Patient', status: 'completed' },
    { ...base, id: 'other-dish', patientName: 'Other Dish Patient', meal: 'Grilled Cheese' },
    { id: 'message', patientName: 'Message Patient', status: 'sent', createdAt: base.createdAt,
      recipient: { id: 'staff', name: 'Avery Brooks', jobTitle: 'Nurse' }, message: 'Please call' },
  ];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (path, options) => {
    if (path === '/api/staff/requests/in-progress' && options?.method === 'PUT') {
      requests = requests.map((request) => request.id === 'in-progress' ? { ...request, status: 'completed' } : request);
      return Response.json(requests.find(({ id }) => id === 'in-progress'));
    }
    expect(path).toBe('/api/staff/requests/all');
    return Response.json(requests);
  }));

  render(<MemoryRouter initialEntries={['/staff/requests?tab=meals&status=completed#request-in-progress']}><StaffRequests /></MemoryRouter>);
  const prep = await screen.findByRole('region', { name: 'Meal prep' });
  expect(within(prep).getAllByRole('heading', { level: 3 }).map((heading) => heading.querySelector('time')?.dateTime))
    .toEqual(['2026-11-29', '2026-11-30']);
  const quantity = within(prep).getByText('2 × Hamburger');
  fireEvent.click(quantity);
  const details = quantity.closest('details')!;
  expect(details.open).toBe(true);
  expect(within(details).getByText('Sent Patient')).toBeTruthy();
  expect(within(details).getByText('In Progress Patient')).toBeTruthy();
  expect(within(details).getByText('No onions')).toBeTruthy();
  expect(within(prep).getByText('1 × Grilled Cheese')).toBeTruthy();
  expect(within(prep).queryByText('Completed Patient')).toBeNull();
  expect(within(prep).queryByText('Message Patient')).toBeNull();

  const list = screen.getByRole('list', { name: 'Meal replacement requests' });
  expect(within(list).queryByText('Completed Patient')).toBeNull();
  const complete = within(list).getByRole('button', { name: 'Mark completed' });
  complete.focus();
  fireEvent.click(complete);
  await waitFor(() => expect(quantity.textContent).toBe('1 × Hamburger'));
  expect(details.open).toBe(true);
  expect(within(details).queryByText('In Progress Patient')).toBeNull();
  expect(within(list).queryByText('In Progress Patient')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('Request marked completed.');
  const viewCompleted = screen.getByRole('button', { name: 'View completed' });
  expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Show' }));
  fireEvent.click(viewCompleted);
  expect(screen.queryByRole('region', { name: 'Meal prep' })).toBeNull();
  const completed = screen.getByRole('list', { name: 'Meal replacement requests' });
  expect(within(completed).getByText('Completed Patient')).toBeTruthy();
  expect(within(completed).getByText('In Progress Patient')).toBeTruthy();
  expect(within(completed).queryByText('Sent Patient')).toBeNull();
  fireEvent.change(screen.getByRole('combobox', { name: 'Show' }), { target: { value: 'open' } });

  requests = requests.map((request) => ({ ...request, status: 'completed' }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh requests' }));
  expect(await within(screen.getByRole('region', { name: 'Meal prep' })).findByText('No open meal replacement requests.')).toBeTruthy();
});

it('uses the full staff inbox layout without changing the dashboard card', async () => {
  vi.stubGlobal('EventSource', undefined);
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json([])));

  const { rerender } = render(<MemoryRouter><StaffRequests /></MemoryRouter>);
  expect((await screen.findByRole('region', { name: 'Staff requests' })).className).toBe('staff-requests');

  rerender(<MemoryRouter><StaffRequests dashboard /></MemoryRouter>);
  expect((await screen.findByRole('region', { name: 'Assigned requests' })).className).toBe('card');
});
