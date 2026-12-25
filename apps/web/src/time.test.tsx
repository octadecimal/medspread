import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { formatDuration, TimeField } from './time';

afterEach(cleanup);

it('tabs through hour, minute and period and submits midnight and noon canonically', async () => {
  const user = userEvent.setup();
  const written: FormData[] = [];
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget)); }}>
    <TimeField label="Midnight" name="start" defaultValue="00:00" required />
    <TimeField label="Noon" name="end" defaultValue="12:00" required />
    <button>Save</button>
  </form>);
  const start = within(screen.getByRole('group', { name: 'Midnight' }));
  const hour = start.getByRole<HTMLInputElement>('spinbutton', { name: 'Midnight hour' });
  const minute = start.getByRole<HTMLInputElement>('spinbutton', { name: 'Midnight minute' });
  const period = start.getByRole<HTMLSelectElement>('combobox', { name: 'Midnight AM/PM' });
  expect([hour.value, minute.value, period.value]).toEqual(['12', '00', 'AM']);
  for (const segment of [hour, minute, period, screen.getByRole('spinbutton', { name: 'Noon hour' })]) {
    await user.tab();
    expect(document.activeElement).toBe(segment);
  }
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(written.map((form) => [...form.entries()])).toEqual([[['start', '00:00'], ['end', '12:00']]]);
});

it('rejects hours outside 1 through 12, missing AM/PM and off-grid minutes', async () => {
  const user = userEvent.setup();
  const written: FormDataEntryValue[] = [];
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget).get('time')!); }}>
    <TimeField label="Fixed time" name="time" step={1800} required />
    <button>Save</button>
  </form>);
  const hour = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Fixed time hour' });
  const minute = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Fixed time minute' });
  const period = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Fixed time AM/PM' });
  const save = screen.getByRole('button', { name: 'Save' });
  fireEvent.change(hour, { target: { value: '17' } });
  fireEvent.change(minute, { target: { value: '15' } });
  expect(hour.validity.rangeOverflow).toBe(true);
  expect(minute.validity.stepMismatch).toBe(true);
  expect(period.validity.valueMissing).toBe(true);
  await user.click(save);
  expect(written).toEqual([]);
  fireEvent.change(hour, { target: { value: '9' } });
  fireEvent.change(minute, { target: { value: '30' } });
  await user.click(save);
  expect(written).toEqual([]);
  period.focus();
  await user.keyboard('p');
  expect(period.value).toBe('PM');
  fireEvent.change(hour, { target: { value: '10' } });
  expect(period.value).toBe('PM');
  await user.click(save);
  expect(written).toEqual(['22:30']);
});

it('accepts optional blanks, blocks partial entry and retains precision until a segment is edited', async () => {
  const user = userEvent.setup();
  const written: FormData[] = [];
  const changed = vi.fn();
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget)); }}>
    <TimeField label="Optional window" name="window" />
    <TimeField label="Exact actual" name="actual" required step={0.001} defaultValue="05:02:03.045" onChange={changed} />
    <button>Save</button>
  </form>);
  const hour = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Exact actual hour' });
  const minute = screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Exact actual minute' });
  const save = screen.getByRole('button', { name: 'Save' });
  hour.focus();
  await user.tab();
  expect(document.activeElement).toBe(minute);
  await user.tab();
  await user.tab();
  expect(document.activeElement).toBe(save);
  expect(changed).not.toHaveBeenCalled();
  await user.click(save);
  expect(written[0]?.get('actual')).toBe('05:02:03.045');
  expect(written[0]?.get('window')).toBe('');

  const optional = screen.getByRole('spinbutton', { name: 'Optional window hour' });
  fireEvent.change(optional, { target: { value: '8' } });
  await user.click(save);
  expect(written).toHaveLength(1);
  fireEvent.change(optional, { target: { value: '' } });
  minute.focus();
  fireEvent.change(minute, { target: { value: '3' } });
  await user.tab();
  expect(minute.value).toBe('03');
  expect(changed).toHaveBeenLastCalledWith('05:03');
  await user.click(save);
  expect(written[1]?.get('actual')).toBe('05:03');
});

it('reads durations in hours and minutes', () => {
  expect([0, 1, 59, 60, 61, 350, 805, 1440, 1505].map(formatDuration)).toEqual(
    ['<1 min', '1 min', '59 min', '1 h', '1 h 1 min', '5 h 50 min', '13 h 25 min', '24 h', '25 h 5 min']);
});
