import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { TimeField } from './time';

afterEach(cleanup);

it('formats midnight and noon and submits canonical times regardless of AM/PM case', async () => {
  const user = userEvent.setup();
  const written: FormData[] = [];
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget)); }}>
    <TimeField label="Midnight" name="start" defaultValue="00:00" required />
    <TimeField label="Noon" name="end" defaultValue="12:00" required />
    <button>Save</button>
  </form>);
  const start = screen.getByLabelText<HTMLInputElement>('Midnight');
  const end = screen.getByLabelText<HTMLInputElement>('Noon');
  expect([start.value, end.value]).toEqual(['12:00 AM', '12:00 PM']);
  fireEvent.change(start, { target: { value: '12:00 am' } });
  fireEvent.change(end, { target: { value: '12:00 pm' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(written.map((form) => [...form.entries()])).toEqual([[['start', '00:00'], ['end', '12:00']]]);
});

it('preserves an invalid draft and blocks 24-hour, missing-meridiem and off-grid input', async () => {
  const user = userEvent.setup();
  const written: FormDataEntryValue[] = [];
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget).get('time')!); }}>
    <TimeField label="Fixed time" name="time" step={1800} required />
    <button>Save</button>
  </form>);
  const time = screen.getByLabelText<HTMLInputElement>('Fixed time');
  const save = screen.getByRole('button', { name: 'Save' });
  for (const value of ['17:00', '9:00', '9:15 AM', '9:00:12 AM']) {
    fireEvent.change(time, { target: { value } });
    await user.click(save);
    expect(time.value).toBe(value);
    expect(time.validity.customError).toBe(true);
  }
  expect(written).toEqual([]);
  fireEvent.change(time, { target: { value: '9:30 PM' } });
  await user.click(save);
  expect(written).toEqual(['21:30']);
});

it('accepts empty optional times and keeps exact seconds and milliseconds', async () => {
  const user = userEvent.setup();
  const written: FormData[] = [];
  render(<form onSubmit={(event) => { event.preventDefault(); written.push(new FormData(event.currentTarget)); }}>
    <TimeField label="Optional window" name="window" />
    <TimeField label="Exact actual" name="actual" required step={0.001} defaultValue="05:02:03.045" />
    <button>Save</button>
  </form>);
  const actual = screen.getByLabelText<HTMLInputElement>('Exact actual');
  expect(actual.value).toBe('5:02:03.045 AM');
  fireEvent.change(actual, { target: { value: '5:02:03.045 PM' } });
  await user.click(screen.getByRole('button', { name: 'Save' }));
  expect(written.map((form) => [...form.entries()])).toEqual([[['window', ''], ['actual', '17:02:03.045']]]);
});
