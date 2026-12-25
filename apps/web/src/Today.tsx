import { Temporal } from '@js-temporal/polyfill';
import type { ClinicSettings, DaySummary, Patient, PatientDaySummary } from '@medspread/contracts';
import { type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest } from './api';
import { errorMessage } from './catalog/resource';
import { ClinicSession } from './clinic-resource';
import { plannedTime, sameTimeZone } from './days/clinic-time';
import { dayReadDeadlineMs, useDayRefresh } from './days/day-refresh';
import { doseNode, type DayNode } from './days/day-rail';
import { DaySpread } from './days/day-spread';
import { useDisplayClock } from './days/display-clock';
import { clinicDate } from './days/day-store';
import { RecordOutcome, type OutcomeSelection } from './days/record-outcome';
import { doseHeadingId } from './days/dose-checklist';
import { summarizeDoses } from './days/dose-summary';
import { UnrecordedNotice } from './days/unrecorded';
import { patientUrl } from './patients/patient-tabs';

type PatientDay = { patient: Patient } & ({ day: DaySummary } | { issue: 'No schedule yet' | 'Schedule unavailable' });

interface TodaySnapshot {
  request: Date;
  clinic?: ClinicSettings;
  patientCount?: number;
  days?: PatientDay[];
  error?: string;
  now: Date;
}

async function readPatientDays(patients: Patient[], date: string, signal: AbortSignal): Promise<PatientDay[]> {
  const summaries = await apiRequest<PatientDaySummary[]>('/patient-day-summaries?date=' + date, { signal }, dayReadDeadlineMs)
    .catch(() => []);
  const byPatient = new Map(summaries.map((summary) => [summary.patientId, summary]));
  return patients.map((patient) => {
    const summary = byPatient.get(patient.id);
    if (summary && 'day' in summary && summary.day.date === date) return { patient, day: summary.day };
    return { patient, issue: summary && 'issue' in summary ? summary.issue : 'Schedule unavailable' };
  });
}

function useToday() {
  const { read } = useContext(ClinicSession);
  const [request, setRequest] = useState(() => new Date());
  const [snapshot, setSnapshot] = useState<TodaySnapshot>();
  const timezone = snapshot?.clinic?.timezone;
  const pending = snapshot?.request !== request || (!snapshot.days && !snapshot.error);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const [patients, clinic] = await Promise.all([
          apiRequest<Patient[]>('/patients', { signal }, dayReadDeadlineMs),
          read(signal, dayReadDeadlineMs),
        ]);
        if (signal.aborted) return;
        const active = patients.filter((patient) => !patient.archivedAt);
        const now = new Date();
        const header = { request, clinic, patientCount: active.length, now };
        if (!active.length) {
          setSnapshot({ ...header, days: [] });
          return;
        }
        const date = clinicDate(clinic.timezone, now);
        setSnapshot((current) => current?.error || (current?.days && current.clinic?.timezone === clinic.timezone
          && clinicDate(clinic.timezone, current.now) === date) ? current : header);
        const days = await readPatientDays(active, date, signal);
        if (signal.aborted) return;
        const completedAt = new Date();
        if (clinicDate(clinic.timezone, completedAt) !== date) {
          setRequest((current) => current === request ? completedAt : current);
        } else {
          setSnapshot({ ...header, now: completedAt, days });
        }
      } catch (error) {
        if (!signal.aborted) setSnapshot({ request, now: new Date(), error: errorMessage(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [read, request]);

  useDayRefresh(timezone, request, pending, setRequest);

  const currentDate = snapshot?.request === request || !snapshot?.clinic?.timezone
    || clinicDate(snapshot.clinic.timezone, snapshot.now) === clinicDate(snapshot.clinic.timezone, request);
  const refresh = useCallback(() => setRequest(new Date()), []);
  return { snapshot: currentDate ? snapshot : undefined, pending, refresh };
}

const upcomingLimit = 10;
// Phones fold the other rows. Today.css hides them.
const phoneAttentionLimit = 3;

interface ReviewDose {
  id: string;
  at: string;
  when: number;
  name: string;
  strengthForm: string;
  ordinal: number;
  checklistDose: boolean;
  status: 'pending' | 'delayed';
}

interface AttentionRow {
  patient: Patient;
  issues: string[];
  past: ReviewDose[];
  outcomes: boolean;
  cause?: string | undefined;
}

function reviewDays(days: PatientDay[], date: string, timezone: string, now: number) {
  const clinicDay = Temporal.PlainDate.from(date);
  const start = clinicDay.toZonedDateTime(timezone).epochMilliseconds;
  const end = clinicDay.add({ days: 1 }).toZonedDateTime(timezone).epochMilliseconds;
  const upcoming: (ReviewDose & { patient: Patient })[] = [];
  const excludedSlots: number[] = [];
  const dots: { key: string; when: number; node: DayNode }[] = [];
  const attention: AttentionRow[] = [];
  const clear: Patient[] = [];
  let unavailable = false;
  let incompatible = false;
  let available = 0;
  let given = 0;
  let total = 0;
  let late = 0;

  for (const row of days) {
    const { patient } = row;
    if ('issue' in row) {
      if (row.issue === 'Schedule unavailable') unavailable = true;
      attention.push({ patient, issues: [row.issue], past: [], outcomes: false });
      continue;
    }
    const { day } = row;
    const summary = summarizeDoses(day);
    const { doses, attention: issues } = summary;
    const outcomes = doses.some(({ status }) => status === 'delayed' || status === 'missed' || status === 'refused');
    const past: ReviewDose[] = [];
    if (!sameTimeZone(day.timezone, timezone)) {
      incompatible = true;
      issues.push('Schedule timezone differs from clinic settings — review schedule');
      attention.push({ patient, issues, past, outcomes });
      continue;
    }

    available++;
    given += summary.given;
    total += doses.length;
    const checklistIds = new Set(day.obligations.map(({ id }) => id));
    const approved = day.scheduleStatus === 'approved' && !day.needsRefresh;
    let unplanned = false;
    for (const [index, { status, obligation }] of doses.entries()) {
      const at = obligation?.currentPlannedAt;
      const when = at ? Date.parse(at) : NaN;
      // DaySpread includes untimed doses in its accessible summary only.
      if (!Number.isFinite(when) || (when >= start && when < end)) {
        const key = patient.id + '/' + (obligation?.id ?? 'received/' + index);
        dots.push({ key, when, node: doseNode(status, when, now) });
      }
      if (!obligation || (status !== 'pending' && status !== 'delayed')) continue;
      const { id, ordinal } = obligation;
      if (!at || !Number.isFinite(when)) {
        unplanned = true;
        continue;
      }
      if (when < start || when >= end) continue;
      const { name, strengthForm } = obligation.medication.rules;
      const dose: ReviewDose = { id, at, when, name, strengthForm, ordinal, status, checklistDose: checklistIds.has(id) };
      if (when < now) {
        if (status === 'pending') past.push(dose);
      } else if (approved) {
        upcoming.push({ ...dose, patient });
      } else {
        excludedSlots.push(when);
      }
    }
    if (unplanned && approved) issues.push('No planned time');
    past.sort((a, b) => a.when - b.when);
    late += past.length;
    if (issues.length || past.length) attention.push({ patient, issues, past, outcomes, cause: day.scheduleCause });
    else clear.push(patient);
  }
  const priority = (row: AttentionRow) => row.past.length ? 0 : row.outcomes ? 1 : 2;
  attention.sort((a, b) => priority(a) - priority(b));
  upcoming.sort((a, b) => a.when - b.when);
  const next = upcoming[0];
  const roundSize = upcoming.filter(dose => dose.when === next?.when).length;
  const excludedAtNext = excludedSlots.filter(when => when === next?.when).length;
  return {
    attention, clear, unavailable, incomplete: unavailable || incompatible, available, given, total, late, dots, next, roundSize,
    excludedAtNext, excludedElsewhere: excludedSlots.length - excludedAtNext,
    upcomingCount: upcoming.length, upcoming: upcoming.slice(0, upcomingLimit),
  };
}

type Review = ReturnType<typeof reviewDays>;

function relativeTime(ms: number) {
  const minutes = Math.ceil(ms / 60000);
  const hours = Math.floor(minutes / 60);
  return minutes === 0 ? 'Now' : 'in ' + [hours && hours + ' h', minutes % 60 && minutes % 60 + ' min'].filter(Boolean).join(' ');
}

function Avatar({ patient }: { patient: Patient }) {
  const initials = patient.name.trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
  return <span className="today-avatar" aria-hidden="true">{initials}</span>;
}

function scheduleUrl(patient: Patient, date: string, dose?: ReviewDose) {
  return patientUrl(patient.id, 'Schedule', date) + (dose?.checklistDose ? '#' + encodeURIComponent(doseHeadingId(dose.id)) : '');
}

function ClinicDay({ review, clinic, date, now }: {
  review: Review; clinic: ClinicSettings; date: string; now: number;
}) {
  const { late, given, total, next, roundSize, dots, incomplete, excludedAtNext, excludedElsewhere } = review;
  const roundLabel = incomplete ? 'next known round' : excludedAtNext || excludedElsewhere ? 'next approved round' : 'next round';
  const emptyLabel = incomplete ? 'Next round unknown' : excludedElsewhere ? 'No approved round' : 'No next round';
  const [time, ...suffix] = next ? plannedTime(next.at, date, clinic.timezone).split(' ') : [];
  const timed = dots.filter(dot => Number.isFinite(dot.when)).length;
  const omitted = total - timed;
  const [chartOpen, setChartOpen] = useState(false);
  return <section className="card today-clinic" aria-label="Clinic day" data-chart={chartOpen ? 'open' : undefined}>
    {incomplete && <p className="today-note">Partial totals · available schedules only</p>}
    <div className="today-stats">
      <div><strong className={late ? 'today-late' : undefined}>{late}</strong> past planned time</div>
      <div><strong>{given}<small> / {total}</small></strong> doses given</div>
      <div>{time ? <><strong>{time}<small> {suffix.join(' ')}</small></strong> {roundLabel} · {roundSize} {roundSize === 1 ? 'dose' : 'doses'}</>
        : <><strong>—</strong> {emptyLabel}</>}</div>
    </div>
    {timed > 0 && <div className="today-chart">
      <DaySpread date={date} timezone={clinic.timezone} window={clinic.medicationWindow} doses={dots} now={now} stacked />
      <div className="today-legend">
        <span data-node="given">Given</span><span data-node="overdue">Past planned time</span>
        <span data-node="missed">Missed</span><span data-node="refused">Refused</span>
        <span data-node="delayed">Delayed</span><span data-node="pending">Unrecorded</span>
      </div>
    </div>}
    {(excludedAtNext > 0 || excludedElsewhere > 0) && <p className="today-note">
      {excludedAtNext > 0 && <>{excludedAtNext} more {excludedAtNext === 1 ? 'dose' : 'doses'} at {time} {suffix.join(' ')} {excludedAtNext === 1 ? 'needs' : 'need'} schedule review. </>}
      {excludedElsewhere > 0 && <>{excludedElsewhere} {next && 'other '}upcoming {excludedElsewhere === 1 ? 'dose needs' : 'doses need'} schedule review.</>}
    </p>}
    {omitted > 0 && <p className="today-note">{omitted} {omitted === 1 ? 'dose has' : 'doses have'} no planned time on this clinic day.</p>}
    {timed > 0 && <button type="button" className="phone-only today-toggle" aria-expanded={chartOpen}
      onClick={() => setChartOpen(!chartOpen)}>{chartOpen ? 'Hide' : 'Show'} day chart</button>}
  </section>;
}

const attentionHeadingId = 'today-attention';

type RecordDose = (patient: Patient, doseId: string, trigger: HTMLButtonElement) => void;

function Attention({ row, date, timezone, now, locked, record, extra }: {
  row: AttentionRow; date: string; timezone: string; now: number; locked: boolean; record: RecordDose; extra: boolean;
}) {
  const { patient, issues, past, cause } = row;
  const outcomes = issues.filter(issue => /^\d+ (delayed|missed|refused)$/.test(issue));
  const schedules = issues.filter(issue => !outcomes.includes(issue));
  const action = schedules.includes('No schedule yet') ? 'Open schedule' : 'Review schedule';
  return <li className={[past.length && 'today-overdue', extra && 'today-extra'].filter(Boolean).join(' ') || undefined}>
    <div className="today-person">
      <Avatar patient={patient} />
      <div className="today-who">
        <Link to={scheduleUrl(patient, date)}>{patient.name}</Link>
        {outcomes.some(issue => /missed|refused/.test(issue)) && <p>Outcomes to review today</p>}
        {schedules.map(issue => <p key={issue}>{issue}</p>)}
        {cause && <p>{cause}</p>}
      </div>
      {outcomes.map(issue => <span key={issue} className="status-tag" data-status={issue.split(' ')[1]}>{issue}</span>)}
      {!!schedules.length && <Link className="today-link" to={scheduleUrl(patient, date)} aria-label={action + ' for ' + patient.name}>
        {action}
      </Link>}
    </div>
    {!!past.length && <details open>
      <summary>Past planned time — no outcome recorded ({past.length})</summary>
      <ul>{past.map(dose => {
        const time = plannedTime(dose.at, date, timezone);
        const title = dose.name + ' · Dose ' + dose.ordinal;
        return <li key={dose.id}>
          <span>{title} · planned <time dateTime={dose.at}>{time}</time></span>
          <span className="status-tag" data-status="delayed">{Math.floor((now - dose.when) / 60000) || '<1'} min</span>
          <button type="button" className="nav-link today-record" data-record={dose.id} disabled={locked}
            aria-label={'Record · ' + patient.name + ' · ' + title + ' · ' + time}
            onClick={(event) => record(patient, dose.id, event.currentTarget)}>Record</button>
        </li>;
      })}</ul>
    </details>}
  </li>;
}

function MorePatients({ rows, open, toggle }: { rows: AttentionRow[]; open: boolean; toggle: () => void }) {
  const late = rows.reduce((sum, row) => sum + row.past.length, 0);
  return <button type="button" className="phone-only today-toggle" aria-expanded={open} onClick={toggle}>
    {open ? 'Show fewer patients' : <>
      Show {rows.length} more {rows.length === 1 ? 'patient' : 'patients'}{' '}
      <small data-late={late > 0 || undefined}>{late || 'none'}{late > 0 && ' more'} past planned time</small>
    </>}
  </button>;
}

export function Today({ children }: { children: ReactNode }) {
  const { snapshot, pending, refresh } = useToday();
  const { clinic, patientCount, days, now: readAt, error } = snapshot ?? {};
  const timezone = clinic?.timezone;
  const date = timezone && readAt ? clinicDate(timezone, readAt) : '';
  const slots = useMemo(() => days?.flatMap(row => 'day' in row
    ? [...row.day.obligations, ...row.day.scheduledCarryovers.map(item => item.obligation)]
      .map(dose => Date.parse(dose.currentPlannedAt ?? '')).filter(Number.isFinite) : []), [days]);
  const now = useDisplayClock(timezone ?? 'UTC', date, slots);
  const review = useMemo(() => days?.length && timezone && clinicDate(timezone, new Date(now)) === date
    ? reviewDays(days, date, timezone, now) : null, [days, date, timezone, now]);
  const complete = review && !review.incomplete;
  const rounds = '/staff/rounds?date=' + date;
  const [selected, setSelected] = useState<OutcomeSelection & { date: string }>();
  const [locked, setLocked] = useState(false);
  const [allShown, setAllShown] = useState(false);
  const folded = review?.attention.slice(phoneAttentionLimit) ?? [];
  const phoneUpcoming = review?.upcoming.filter((dose) => dose.when === review.next?.when).length ?? 0;
  const following = useRef<string[]>([]);
  const focusAfterSave = useRef(false);
  const list = useRef<HTMLUListElement>(null);

  const record: RecordDose = (patient, doseId, trigger) => {
    const buttons = [...list.current!.querySelectorAll<HTMLElement>('[data-record]')];
    const index = buttons.indexOf(trigger);
    following.current = [...buttons.slice(index + 1), ...buttons.slice(0, index)].map((button) => button.dataset.record!);
    focusAfterSave.current = false;
    setSelected({ patient, doseId, trigger, date, attempt: (selected?.attempt ?? 0) + 1 });
  };
  const afterSave = () => { focusAfterSave.current = true; };

  // Wait until the schedule update and the refresh have redrawn the list, unless staff have moved on.
  useEffect(() => {
    if (!focusAfterSave.current || locked || pending) return;
    focusAfterSave.current = false;
    const heading = document.getElementById(attentionHeadingId);
    if (document.activeElement !== heading && document.activeElement !== document.body) return;
    const buttons = [...list.current!.querySelectorAll<HTMLButtonElement>('[data-record]')]
      .filter((button) => button.closest('details')!.open && button.dataset.record !== selected?.doseId
        && getComputedStyle(button.closest('.today-extra') ?? button).display !== 'none');
    const next = following.current.map((id) => buttons.find((button) => button.dataset.record === id)).find(Boolean);
    (next ?? buttons[0] ?? heading)?.focus();
  }, [locked, pending, selected]);

  return <div className="staff-today">
    <div className="page-heading today-heading">
      <div>
        <h1>Today</h1>
        {date && <p className="muted">
          <time dateTime={date}>{new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: timezone }).format(readAt)}</time>
          {!!patientCount && <> · <span>{patientCount} active {patientCount === 1 ? 'patient' : 'patients'}</span></>}
        </p>}
      </div>
      <div className="actions today-actions">
        <button className="ghost" type="button" aria-label="Refresh" title="Refresh" disabled={pending} onClick={refresh}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" /></svg>
        </button>
        {date && <Link className="nav-link primary" to={rounds}>
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="m9 5-4 4a6 6 0 0 0 8 8l4-4a6 6 0 0 0-8-8ZM7 7l10 10" /></svg>
          Medication rounds
        </Link>}
        <Link className="nav-link" to={'/staff/groups' + (date ? '?date=' + date : '')}>Groups</Link>
        <Link className="nav-link" to="/staff/handoff">Shift handoff</Link>
      </div>
    </div>
    <div className="today-progress">
      {pending && (days || error) && <p role="status">Refreshing today’s schedules…</p>}
    </div>
    {pending && !days && !error && <p className="card muted" role="status">Loading today’s schedules…</p>}
    {error && <p className="error" role="alert">Today’s schedules could not be loaded. {error} Use Refresh to retry.</p>}
    {review?.unavailable && <p className="error" role="alert">Today’s schedules are incomplete. Use Refresh to retry.</p>}
    {selected && <RecordOutcome key={selected.attempt} selected={selected} date={selected.date} refresh={refresh}
      setLocked={setLocked} lockWhileOpen={false} returnFocusId={attentionHeadingId} afterSave={afterSave}
      refreshHint="Refresh to see changes." />}
    {patientCount === 0 && <p className="card muted">No active patients. <Link className="today-link" to="/patients">Patients</Link></p>}
    {review && review.available > 0 && clinic && <ClinicDay review={review} clinic={clinic} date={date} now={now} />}
    {!!days?.length && date && <UnrecordedNotice today={date} days={days} />}
    <div className="today-columns">
      <div>
        <section className="card today-list" aria-labelledby={attentionHeadingId} data-all={allShown ? 'open' : undefined}>
          <header><h2 id={attentionHeadingId} tabIndex={-1}>Needs attention</h2>{review && <span>· {review.attention.length}</span>}</header>
          <ul ref={list}>{review?.attention.map((row, index) => <Attention key={row.patient.id} row={row} date={date} timezone={timezone!}
            now={now} locked={locked} record={record} extra={index >= phoneAttentionLimit} />)}</ul>
          {folded.length > 0 && <MorePatients rows={folded} open={allShown} toggle={() => setAllShown(!allShown)} />}
          {complete && !review.attention.length && <p className="today-note">Nothing needs attention.</p>}
          {complete && review.clear.length > 0 && <footer>
            <div>{review.clear.slice(0, 5).map(patient => <Avatar patient={patient} key={patient.id} />)}</div>
            <span><b>{review.clear.length} {review.clear.length === 1 ? 'patient' : 'patients'} on track</b> · nothing needed right now</span>
          </footer>}
        </section>
        <section className="card today-list" aria-labelledby="today-upcoming">
          <header><h2 id="today-upcoming">Coming up</h2>{date && <Link className="today-link" to={rounds}>Open rounds</Link>}</header>
          <ol>{review?.upcoming.map((dose, index) => {
            const { patient, name, strengthForm, at, ordinal, checklistDose, when } = dose;
            const time = plannedTime(at, date, timezone!);
            return <li key={patient.id + '/' + dose.id} className={when === review.next?.when ? undefined : 'today-later'}>
              {review.upcoming[index - 1]?.when !== when && <h3>
                <time dateTime={at}>{time}</time> <span>{relativeTime(when - now)}</span>
              </h3>}
              <div className="today-person">
                <Avatar patient={patient} />
                <div className="today-who">
                  <Link to={scheduleUrl(patient, date, dose)}
                    aria-label={checklistDose ? [patient.name, name, 'Dose ' + ordinal, time].join(' · ') : undefined}>{patient.name}</Link>
                  <p>{name}{strengthForm && ' · ' + strengthForm}</p>
                  <span className="sr-only">Planned {time} · {dose.status === 'delayed' ? 'Delayed' : 'Not recorded yet'}</span>
                </div>
                {dose.status === 'delayed' && <span className="status-tag" data-status="delayed">Delayed</span>}
              </div>
            </li>;
          })}</ol>
          {complete && !review.upcoming.length && <p className="today-note">
            {review.excludedElsewhere ? 'No approved upcoming doses.' : 'No upcoming doses.'}
          </p>}
          {review && review.upcomingCount > upcomingLimit && <p className="today-note wide-only">
            Showing {upcomingLimit} of {review.upcomingCount} upcoming doses.
          </p>}
          {review && review.upcomingCount > phoneUpcoming && <p className="today-note phone-only">
            Showing {phoneUpcoming} of {review.upcomingCount} upcoming doses.
          </p>}
        </section>
      </div>
      {children}
    </div>
  </div>;
}
