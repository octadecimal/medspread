import { render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { expect, it } from 'vitest';
import { DayRail } from './day-rail';

it('exposes the named dose and its focus target without changing other rows', () => {
  const ref = createRef<HTMLLIElement>();
  const { unmount } = render(<DayRail now={0} entries={[
    { key: 'dose', when: 1, time: '8 AM', node: 'pending',
      body: <><span id="name">Tablet</span><span id="state">Not recorded yet</span></>,
      rowProps: { 'aria-labelledby': 'name', 'aria-describedby': 'state', tabIndex: -1, ref } },
    { key: 'event', when: 2, time: '9 AM', node: 'event', body: 'Visit' },
  ]} />);
  const row = screen.getByRole('listitem', { name: 'Tablet', description: 'Not recorded yet' });
  expect(ref.current).toBe(row);
  row.focus();
  expect(document.activeElement).toBe(row);
  expect(screen.getByRole('listitem', { name: '' }).hasAttribute('tabindex')).toBe(false);
  unmount();
});
