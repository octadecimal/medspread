import type { Immutable } from '@hookstate/core';
import type { DayPlan, SchedulePreviewInput, ScheduleProposal } from '@medspread/contracts';
import { useState, type FormEvent } from 'react';
import { formatTime, TimeField } from '../time';
import { ClinicTimeField, clinicTimestamp, plannedTime } from './clinic-time';
import { DayDialog } from './day-dialog';
import { useRecordWrite } from './day-store';
import { ScheduleProblems } from './schedule-problems';

type Draft = Pick<SchedulePreviewInput, 'scheduleFrom' | 'overrides'>;
type Preview = { draft: Draft; proposal: ScheduleProposal };
const doseName = ({ medication, ordinal }: Immutable<DayPlan['obligations'][number]>) => medication.rules.name + ' · Dose ' + ordinal;

function Comparison({ day, preview }: { day: Immutable<DayPlan>; preview: Preview }) {
  const { draft, proposal: { result } } = preview;
  const time = (instant: string | null) => instant ? plannedTime(instant, day.date, day.timezone) : '—';
  const rows: { key: string; label: string; current: string; proposed: string }[] = [];
  if (draft.scheduleFrom) {
    rows.push({ key: 'resume', label: 'Resume medications', current: time(day.scheduleFrom), proposed: time(draft.scheduleFrom) });
  }
  const meeting = day.meetings.find(({ id }) => id === draft.overrides?.meeting?.assignmentId);
  if (meeting && draft.overrides?.meeting) {
    rows.push({
      key: 'meeting', label: meeting.rules.name, current: formatTime(meeting.rules.startTime),
      proposed: formatTime(draft.overrides.meeting.startTime),
    });
  }
  const doses = new Map(day.obligations.map((dose) => [dose.id, dose]));
  const pin = draft.overrides?.pin;
  const pinned = pin && doses.get(pin.obligationId);
  if (pin && pinned) {
    rows.push({
      key: 'pin', label: 'Pin ' + doseName(pinned), current: time(pinned.pinnedAt), proposed: time(pin.pinnedAt),
    });
  }
  for (const { obligationId, previousAt, scheduledAt } of result.assignments) {
    const dose = doses.get(obligationId);
    if (dose) rows.push({ key: obligationId, label: doseName(dose), current: time(previousAt), proposed: time(scheduledAt) });
  }
  return <div className="space-y-3">
    {rows.length > 0 && <div className="overflow-hidden rounded-md border border-slate-200">
      <table className="w-full table-fixed text-left text-sm leading-snug wrap-anywhere [&_td]:px-2 [&_td]:py-1.5 [&_th]:px-2 [&_th]:py-1.5">
        <caption className="sr-only">Schedule comparison</caption>
        <thead className="bg-slate-50 text-xs text-slate-600">
          <tr><th className="w-2/5" scope="col">Item</th><th scope="col">Current</th><th scope="col">Proposed</th></tr>
        </thead>
        <tbody>{rows.map(({ key, label, current, proposed }) => <tr key={key} className="border-t border-slate-200">
          <th className="font-medium" scope="row">{label}</th><td>{current}</td>
          <td className="bg-blue-50 font-semibold text-blue-950">{proposed}</td>
        </tr>)}</tbody>
      </table>
    </div>}
    <ScheduleProblems day={day} result={result} />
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
    if (meetingId || doseId) {
      draft.overrides = {
        ...(meetingId && { meeting: { assignmentId: meetingId, startTime } }),
        ...(doseId && { pin: { obligationId: doseId, pinnedAt } }),
      };
    }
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

  return <DayDialog title="Preview schedule changes" trigger={trigger} close={close} busy={write.busy}>
    <p className="muted text-xs">{base.date} · {base.timezone}</p>
    <form className="dialog-form" onSubmit={(event) => void generate(event)} onChange={() => { setPreview(undefined); setInvalid(false); }}>
      <fieldset disabled={write.busy || stale}>
        <label className="flex min-h-11 cursor-pointer flex-row items-center gap-2">
          <input type="checkbox" className="size-4 min-h-0 shrink-0 p-0 accent-blue-700"
            checked={resume} onChange={(event) => setResume(event.target.checked)} /> Set a resume time
        </label>
        {resume && <ClinicTimeField label="Resume medications at" name="scheduleFrom" timezone={base.timezone}
          date={base.date} initial={initialResume} step={60} />}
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
        {selectedDose && <ClinicTimeField key={doseId} label="Pinned dose time" name="pinnedAt" timezone={base.timezone} date={base.date} initial={initialPin} />}
      </fieldset>
      {invalid && <p className="error" role="alert">Enter a valid local time and select an offset when required.</p>}
      <button type="submit" disabled={write.busy || stale || (!resume && !meetingId && !doseId)}>Preview schedule</button>
    </form>
    {write.busy && <p role="status">{preview ? 'Applying schedule…' : 'Generating preview…'}</p>}
    {stale && <p role="alert" className="error">This day changed. Close and reopen the preview to review the refreshed schedule.</p>}
    {write.failure && <p role="alert" className="error">{write.failure}</p>}
    {preview && !stale && write.error?.status !== 409 && <>
      <Comparison day={base} preview={preview} />
      {canApply && <button className="primary mt-3" type="button" disabled={write.busy} onClick={() => void apply()}>Apply changes</button>}
    </>}
  </DayDialog>;
}
