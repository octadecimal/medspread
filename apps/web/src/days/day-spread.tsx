import { Temporal } from '@js-temporal/polyfill';
import type { DayNode } from './day-rail';
import { plannedTime } from './clinic-time';

type Dot = { key: string; when: number; node: DayNode; moved?: boolean };
type Band = { key: string; when: number; duration: number };

export function DaySpread({ date, timezone, window, doses, events = [], now, stacked = false, axis, labelPrefix }: {
  date: string; timezone: string; window?: { start: string; end: string };
  doses: Dot[]; events?: Band[]; now?: number | undefined; stacked?: boolean;
  axis?: { start: number; end: number }; labelPrefix?: string;
}) {
  const timed = doses.filter(({ when }) => Number.isFinite(when));
  const bands = events.filter(({ when }) => Number.isFinite(when));
  if (!axis && !timed.length && !bands.length) return null;
  const boundary = (time: string) => Temporal.PlainDateTime.from(date + 'T' + time).toZonedDateTime(timezone).epochMilliseconds;
  const endOf = (event: Band) => event.when + event.duration * 60000;
  const first = Math.min(...timed.map(d => d.when), ...bands.map(b => b.when));
  const last = Math.max(...timed.map(d => d.when), ...bands.map(endOf));
  const start = Math.min(axis?.start ?? Infinity, window ? boundary(window.start) : Infinity, first);
  const end = Math.max(axis?.end ?? -Infinity, window ? boundary(window.end) : start, last);
  const label = (ms: number) => plannedTime(new Date(ms).toISOString(), date, timezone);
  const range = (a: number, b: number) => a === b ? label(a) : label(a) + ' to ' + label(b);
  const position = (ms: number) => 100 * (ms - start) / Math.max(1, end - start);
  const columns = new Map<number, Dot[]>();
  for (const dose of timed) {
    const group = columns.get(dose.when) ?? [];
    group.push(dose);
    columns.set(dose.when, group);
  }
  const height = Math.max(...Array.from(columns.values(), group => group.length), 1);
  const cluster = stacked || height > 1;
  const counts = new Map<DayNode, number>();
  for (const { node } of timed) counts.set(node, (counts.get(node) ?? 0) + 1);
  const summary = [
    ...(labelPrefix ? [labelPrefix] : []),
    window ? range(start, end) : !Number.isFinite(first) ? 'No planned placements'
      : (first === last ? 'Planned placement at ' : 'Planned placements ') + range(first, last),
    timed.length + (timed.length === 1 ? ' timed dose' : ' timed doses'),
    ...Array.from(counts, ([node, count]) => count + ' ' + (node === 'overdue' ? 'past planned time' : node)),
    (doses.length - timed.length) + ' without a planned slot',
    bands.length + (bands.length === 1 ? ' event' : ' events'),
    ...(now === undefined ? [] : ['Now ' + label(now)]),
  ].join(', ');
  return <div className="day-spread" role="img" aria-label={summary} data-stacked={cluster}>
    <div className="spread-axis" style={{ marginTop: (cluster ? height * 11 : 8) + 12 }}>
      {now !== undefined && <div className="spread-past" style={{ width: Math.min(100, Math.max(0, position(now))) + '%' }} />}
      {bands.map(event => <span key={event.key} className="spread-band" style={{
        left: position(event.when) + '%', width: position(endOf(event)) - position(event.when) + '%',
      }} />)}
      {[...columns].map(([when, group]) => <span className="spread-column" key={when} style={{ left: position(when) + '%' }}>
        {group.map(dot => <span key={dot.key} data-node={dot.node} data-moved={dot.moved} />)}
      </span>)}
      {now !== undefined && now >= start && now <= end && <span className="spread-now" style={{ left: position(now) + '%' }} />}
    </div>
    <div className="spread-labels"><span>{label(start)}</span><span>{label(end)}</span></div>
  </div>;
}
