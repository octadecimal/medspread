import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { DaySpread } from './day-spread';

it('aligns an empty comparison track and a scheduled track without changing standalone spreads', () => {
  const props = { date: '2026-11-24', timezone: 'UTC', window: { start: '08:00', end: '19:00' } };
  const axis = { start: Date.parse('2026-11-24T07:00Z'), end: Date.parse('2026-11-24T21:00Z') };
  const view = render(<DaySpread {...props} doses={[]} />);
  expect(view.queryByRole('img')).toBeNull();
  view.rerender(<DaySpread {...props} axis={axis} doses={[]} />);
  expect(view.getByRole('img').getAttribute('aria-label')).toContain('7:00 AM to 9:00 PM, 0 timed doses');
  const doses = [{ key: 'dose', when: Date.parse('2026-11-24T14:00Z'), node: 'pending' as const }];
  view.rerender(<DaySpread {...props} axis={axis} doses={doses} />);
  expect(view.getByRole('img').getAttribute('aria-label')).toContain('7:00 AM to 9:00 PM, 1 timed dose');
  expect(view.container.querySelector<HTMLElement>('.spread-column')?.style.left).toBe('50%');
  view.unmount();
});
