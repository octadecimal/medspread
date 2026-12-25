import type { Immutable } from '@hookstate/core';
import type { DayPlan, DoseStatus, SchedulePreviewInput, ScheduleProposal } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { formatTime, TimeField } from '../time';
import { clinicOccurrences, ClinicTimeField, clinicTimestamp, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { DaySpread } from './day-spread';
import { useRecordWrite } from './day-store';
import { statusLabels } from './dose-checklist';
import { ScheduleProblems } from './schedule-problems';

type Draft = Pick<SchedulePreviewInput, 'scheduleFrom' | 'overrides'>;
type Preview = { draft: Draft; proposal: ScheduleProposal };
const doseName = ({ medication, ordinal }: Immutable<DayPlan['obligations'][number]>) => medication.rules.name + ' · Dose ' + ordinal;

function changeLabel(from: number, to: number) {
  if (!Number.isFinite(from)) return 'New';
  if (from === to) return 'No change';
  const minutes = Math.abs(to - from) / 60000;
  const duration = [minutes >= 60 && Math.floor(minutes / 60) + ' h', minutes % 60 && minutes % 60 + ' min'];
  return (to > from ? '+' : '−') + duration.filter(Boolean).join(' ');
}

function Comparison({ day, preview, complete }: { day: Immutable<DayPlan>; preview: Preview; complete: boolean }) {
  const { draft, proposal: { result } } = preview;
  const { date, timezone, medicationWindow } = day;
  const time = (instant: string | null) => instant ? plannedTime(instant, date, timezone) : '—';
  const epoch = (instant: string | null) => instant ? Date.parse(instant) : Infinity;
  const rows: { key: string; label: string; current: string; proposed: string; change: string; when: number; recorded?: DoseStatus }[] = [];
  function addSetting(key: string, label: string, from: string | null, to: string) {
    rows.push({ key, label, current: time(from), proposed: time(to), change: changeLabel(epoch(from), epoch(to)), when: -Infinity });
  }
  if (draft.scheduleFrom) addSetting('resume', 'Plan from', day.scheduleFrom, draft.scheduleFrom);
  const pin = draft.overrides?.pin;
  const pinned = pin && day.obligations.find(({ id }) => id === pin.obligationId);
  if (pin && pinned) addSetting('pin', 'Pin ' + doseName(pinned), pinned.pinnedAt, pin.pinnedAt);

  const starts = (local: string) => clinicOccurrences(date + 'T' + local, timezone).map(at => at.epochMilliseconds);
  const meeting = draft.overrides?.meeting;
  const events = day.meetings.map(({ id, rules }) => {
    const start = meeting?.assignmentId === id ? meeting.startTime : rules.startTime;
    const current = starts(rules.startTime);
    const proposed = starts(start);
    const bands = (times: number[]) => times.map(when => ({ key: id + when, when, duration: rules.durationMinutes }));
    const label = (local: string, times: number[]) => formatTime(local)
      + (!times.length ? ' (nonexistent)' : times.length > 1 ? ' (repeated)' : '');
    rows.push({
      key: 'event-' + id, label: rules.name + ' · Event', when: current[0] ?? Infinity,
      current: label(rules.startTime, current), proposed: label(start, proposed),
      change: start === rules.startTime ? 'No change' : current.length === 1 && proposed.length === 1
        ? changeLabel(current[0]!, proposed[0]!) : 'Check time',
    });
    return { current: bands(current), proposed: bands(proposed) };
  });

  const assignments = new Map(result.assignments.map(slot => [slot.obligationId, slot]));
  const unresolved = new Set(result.unresolved);
  const doses = day.obligations.filter(dose => dose.status !== 'cancelled').map(dose => {
    const { id, status, currentPlannedAt } = dose;
    const recorded = status !== 'pending' && status !== 'delayed';
    const slot = recorded ? undefined : assignments.get(id);
    const from = slot ? slot.previousAt : currentPlannedAt;
    const to = !recorded && unresolved.has(id) ? null : slot ? slot.scheduledAt : currentPlannedAt;
    const change = recorded ? statusLabels[status] : unresolved.has(id) ? 'Unresolved' : to ? changeLabel(epoch(from), epoch(to)) : 'No slot';
    rows.push({
      key: id, label: doseName(dose) + (status === 'delayed' ? ' · Delayed' : ''),
      current: time(from), proposed: time(to), change, when: epoch(from ?? to), ...(recorded && { recorded: status }),
    });
    return {
      recorded,
      current: { key: id, when: epoch(from), node: status },
      proposed: { key: id, when: epoch(to), node: status, moved: !!to && epoch(from) !== epoch(to) },
    };
  }).filter(dose => !dose.recorded || Number.isFinite(dose.current.when));
  const bands = events.flatMap(event => [...event.current, ...event.proposed]);
  const slots = doses.flatMap(dose => [dose.current.when, dose.proposed.when]).filter(Number.isFinite);
  const axis = {
    start: Math.min(...slots, ...bands.map(event => event.when)),
    end: Math.max(...slots, ...bands.map(event => event.when + event.duration * 60000)),
  };
  rows.sort((a, b) => a.when - b.when);
  const timed = doses.filter(({ proposed, recorded }) => !recorded && Number.isFinite(proposed.when));
  const earlier = timed.filter(({ current, proposed }) => Number.isFinite(current.when) && proposed.when < current.when).length;
  const later = timed.filter(({ current, proposed }) => proposed.when > current.when).length;
  const added = timed.filter(({ current }) => !Number.isFinite(current.when)).length;
  const unchanged = timed.length - earlier - later - added;
  const summary = [
    earlier && earlier + ' earlier', later && later + ' later', added && added + ' newly scheduled',
    unchanged && unchanged + ' unchanged', unresolved.size && unresolved.size + ' unresolved',
  ].filter(Boolean).join(' · ');

  return <div className="schedule-comparison">
    <h3>Schedule comparison</h3>
    {summary && <p className="muted">Doses · {summary}</p>}
    {(['current', 'proposed'] as const).map(side => <div className="comparison-track" key={side} data-side={side}>
      <span>{side === 'current' ? 'Current' : 'Proposed'}</span>
      <DaySpread date={date} timezone={timezone} window={medicationWindow} axis={axis}
        labelPrefix={side === 'current' ? 'Current' : 'Proposed'}
        doses={doses.map(dose => dose[side])} events={events.flatMap(event => event[side])} />
    </div>)}
    <table>
      <caption className="sr-only">Schedule comparison</caption>
      <thead><tr><th scope="col">Item</th><th scope="col">Current</th><th scope="col">Proposed</th><th scope="col">Change</th></tr></thead>
      <tbody>{rows.map(({ key, label, current, proposed, change, recorded }) =>
        <tr key={key} data-change={recorded || change === 'No change' ? 'same' : proposed === '—' ? 'missing' : 'moved'}>
          <th scope="row">{label}</th>
          <td>{current}</td>
          <td><span aria-hidden="true">→ </span>{proposed}</td>
          <td><span className={recorded ? 'status-tag' : undefined} data-status={recorded}>{change}</span></td>
        </tr>)}</tbody>
    </table>
    <div className="schedule-result" data-complete={complete} role="status">
      <ScheduleProblems day={day} result={result} />
    </div>
  </div>;
}

export function WhatIfSchedule({ day, trigger, initialResume, close, refresh, update, isCurrent }: {
  day: Immutable<DayPlan>; trigger: HTMLElement; initialResume: string | undefined; close: () => void; refresh: () => void;
  update: (day: DayPlan) => boolean; isCurrent: (id: string, version: number) => boolean;
}) {
  const [base] = useState(day);
  const [resume, setResume] = useState(false);
  const [meetingId, setMeetingId] = useState('');
  const [doseId, setDoseId] = useState('');
  const [preview, setPreview] = useState<Preview>();
  const [invalid, setInvalid] = useState(false);
  const write = useRecordWrite(refresh);
  const path = '/days/' + base.id;
  const stale = base.id !== day.id || base.version !== day.version;
  const selectedMeeting = base.meetings.find(({ id }) => id === meetingId);
  const doses = base.obligations.filter(({ status }) => status === 'pending' || status === 'delayed');
  const selectedDose = doses.find(({ id }) => id === doseId);
  const planned = selectedDose?.pinnedAt ?? selectedDose?.currentPlannedAt;
  const initialPin = planned && clinicTimestamp(planned, base.timezone).startsWith(base.date + ' ') ? planned : undefined;
  const result = preview?.proposal.result;
  const canApply = result && (result.status === 'optimal' || result.status === 'feasible') && !result.unresolved.length;

  async function generate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (write.busy || !isCurrent(base.id, base.version)) return;
    setPreview(undefined);
    const form = new FormData(event.currentTarget);
    const scheduleFrom = String(form.get('scheduleFrom') ?? '');
    const startTime = String(form.get('startTime') ?? '');
    const pinnedAt = String(form.get('pinnedAt') ?? '');
    const missingTime = (resume && !scheduleFrom) || (meetingId && !startTime) || (doseId && !pinnedAt);
    setInvalid(Boolean(missingTime));
    if (missingTime || (!resume && !meetingId && !doseId)) return;
    const draft: Draft = {};
    if (resume) draft.scheduleFrom = scheduleFrom;
    // Sent even when empty, so the server knows this preview is a trial.
    draft.overrides = {
      ...(meetingId && { meeting: { assignmentId: meetingId, startTime } }),
      ...(doseId && { pin: { obligationId: doseId, pinnedAt } }),
    };
    const proposal = await write.submit<ScheduleProposal>(path + '/schedule-preview', 'POST', { ...draft, expectedVersion: base.version });
    if (proposal && isCurrent(base.id, base.version)) setPreview({ proposal, draft });
  }

  async function apply() {
    if (!canApply || !preview || write.busy || !isCurrent(base.id, base.version)) return;
    const updated = await write.submit<DayPlan>(path + '/schedule-apply', 'POST', {
      proposalId: preview.proposal.id, expectedVersion: base.version,
    });
    if (updated && update(updated)) close();
  }

  return <DayDialog title="Try a change" trigger={trigger} close={close} busy={write.busy}>
    <div className="schedule-preview">
      <p className="muted">{base.date} · {base.timezone}</p>
      <p className="muted mt-1">See what moves before you decide. Nothing is saved until you choose Save changes.</p>
      <form className="dialog-form" onSubmit={(event) => void generate(event)} onChange={() => { setPreview(undefined); setInvalid(false); }}>
        <fieldset disabled={write.busy || stale}>
          <div>
            <label className="resume-option">
              <input type="checkbox" className="size-4 min-h-0 shrink-0 p-0"
                checked={resume} onChange={(event) => setResume(event.target.checked)} /> Plan from a chosen time
            </label>
            {resume && <ClinicTimeField label="Plan from" name="scheduleFrom" timezone={base.timezone}
              date={base.date} initial={initialResume} step={60} />}
          </div>
          {base.meetings.length > 0 && <label>Move event
            <select value={meetingId} onChange={(event) => setMeetingId(event.target.value)}>
              <option value="">Keep event times</option>
              {base.meetings.map(({ id, rules }) => <option key={id} value={id}>{rules.name} · {formatTime(rules.startTime)}</option>)}
            </select>
          </label>}
          {selectedMeeting && <TimeField key={meetingId} label="New event start" name="startTime" defaultValue={selectedMeeting.rules.startTime} required />}
          {doses.length > 0 && <label>Pin dose
            <select value={doseId} onChange={(event) => setDoseId(event.target.value)}>
              <option value="">Keep dose pins</option>
              {doses.map((dose) => <option key={dose.id} value={dose.id}>{doseName(dose)}</option>)}
            </select>
          </label>}
          {selectedDose && <div><ClinicTimeField key={doseId} label="Pinned dose time" name="pinnedAt" timezone={base.timezone} date={base.date} initial={initialPin} /></div>}
          <button type="submit" className={canApply ? undefined : 'primary'} disabled={!resume && !meetingId && !doseId}>Preview schedule</button>
        </fieldset>
        {invalid && <p className="error" role="alert">Enter a valid local time and select an offset when required.</p>}
      </form>
      {write.busy && <p role="status">{preview ? 'Saving changes…' : 'Generating preview…'}</p>}
      {stale && <p role="alert" className="error">This day changed. Close and reopen this dialog to review the refreshed schedule.</p>}
      {write.failure && <p role="alert" className="error">{write.failure}</p>}
      {preview && !stale && write.error?.status !== 409 && <>
        <Comparison day={base} preview={preview} complete={!!canApply} />
        <div className="actions">
          <button type="button" className="ghost" disabled={write.busy} onClick={close}>Cancel</button>
          {canApply && <button className="primary" type="button" disabled={write.busy} onClick={() => void apply()}>Save changes</button>}
        </div>
      </>}
    </div>
  </DayDialog>;
}
