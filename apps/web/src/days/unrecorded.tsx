import type { Immutable } from '@hookstate/core';
import { Temporal } from '@js-temporal/polyfill';
import type { DaySummaryObligation, Patient, PatientDaySummary } from '@medspread/contracts';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { apiRequest } from '../api';
import { dayReadDeadlineMs } from './day-refresh';

export const previousDate = (date: string) => Temporal.PlainDate.from(date).subtract({ days: 1 }).toString();

// Doses with no planned time go last. Two of them subtract to NaN, which keeps their order.
const plannedOrder = ({ currentPlannedAt }: Immutable<DaySummaryObligation>) =>
  currentPlannedAt ? Date.parse(currentPlannedAt) : Infinity;

export interface UnrecordedPatient {
  patient: Immutable<Patient>;
  timezone: string;
  doses: Immutable<DaySummaryObligation>[];
}

/** Pending and delayed doses on a past clinic day. Incomplete means some patient's day could not be read. */
export function unrecordedDoses(patients: Immutable<Patient[]>, summaries: Immutable<PatientDaySummary[]>, date: string) {
  const byPatient = new Map(summaries.map((summary) => [summary.patientId, summary]));
  const rows: UnrecordedPatient[] = [];
  let count = 0;
  let incomplete = false;
  for (const patient of patients) {
    if (patient.archivedAt) continue;
    const summary = byPatient.get(patient.id);
    if (summary && 'issue' in summary && summary.issue === 'No schedule yet') continue;
    if (!summary || 'issue' in summary || summary.day.date !== date) {
      incomplete = true;
      continue;
    }
    const received = new Set(summary.day.receivedAdministrations.map(({ obligationId }) => obligationId));
    const doses = summary.day.obligations
      .filter(({ id, status }) => (status === 'pending' || status === 'delayed') && !received.has(id))
      .sort((a, b) => plannedOrder(a) - plannedOrder(b) || 0);
    if (!doses.length) continue;
    count += doses.length;
    rows.push({ patient, timezone: summary.day.timezone, doses });
  }
  return { rows, count, incomplete };
}

/** One line on Today. `days` is a new list whenever Today reads its schedules again. */
export function UnrecordedNotice({ today, days }: { today: string; days: readonly { patient: Patient }[] }) {
  const date = previousDate(today);
  const [read, setRead] = useState<{ date: string; patients: Patient[]; summaries?: PatientDaySummary[] }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // Compare the summaries only with the roster they were read for.
    const patients = days.map(({ patient }) => patient);
    void apiRequest<PatientDaySummary[]>('/patient-day-summaries?date=' + date, { signal }, dayReadDeadlineMs).then(
      (summaries) => { if (!signal.aborted) setRead({ date, patients, summaries }); },
      () => { if (!signal.aborted) setRead({ date, patients }); },
    );
    return () => controller.abort();
  }, [date, days]);

  if (read?.date !== date) return null;
  const result = read.summaries && unrecordedDoses(read.patients, read.summaries, date);
  if (result && !result.count && !result.incomplete) return null;
  const { count = 0, incomplete = false } = result ?? {};
  return <p className="card today-note today-yesterday" role="status">
    <span>{!result ? 'Yesterday’s unrecorded doses could not be loaded.'
      : !count ? 'Yesterday’s doses could not all be checked.'
        : (incomplete ? 'At least ' : '') + count + (count === 1 ? ' dose from yesterday has' : ' doses from yesterday have')
          + ' no outcome.' + (incomplete ? ' Some schedules are unavailable.' : '')}</span>
    {' '}<Link className="today-link" to={'/staff/rounds?date=' + date}>Open yesterday’s rounds</Link>
  </p>;
}
