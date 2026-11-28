import type { Meeting, MeetingInput } from '@medspread/contracts';
import { formatWindow, TimeField } from '../time';
import { Catalog } from './Catalog';

function meetingWindow(start: string, durationMinutes: number) {
  const [hour, minute] = start.split(':').map(Number);
  const endMinutes = (hour! * 60 + minute! + durationMinutes % 1440) % 1440;
  const end = String(Math.floor(endMinutes / 60)).padStart(2, '0') + ':' + String(endMinutes % 60).padStart(2, '0');
  return formatWindow({ start, end });
}

function compareMeetings(left: Meeting, right: Meeting) {
  return left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name);
}

export function Meetings() {
  return (
    <Catalog<Meeting, MeetingInput>
      path="/meetings"
      title="Meetings"
      noun="meeting"
      compare={compareMeetings}
      summarize={(row) => meetingWindow(row.startTime, row.durationMinutes)}
      readForm={(form) => ({
        name: String(form.get('name')),
        startTime: String(form.get('startTime')),
        durationMinutes: Number(form.get('durationMinutes')),
      })}
      renderEditor={({ row, renderForm }) => renderForm(
        <div className="fields">
          <label>Name<input name="name" defaultValue={row?.name} required /></label>
          <TimeField label="Start time" name="startTime" defaultValue={row?.startTime} required />
          <label>Duration (minutes)<input name="durationMinutes" type="number" min="1" defaultValue={row?.durationMinutes} required /></label>
        </div>
      )}
    />
  );
}
