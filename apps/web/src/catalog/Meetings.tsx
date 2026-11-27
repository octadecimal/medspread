import type { Meeting, MeetingInput } from '@medspread/contracts';
import { formatTime, TimeField } from '../time';
import { Catalog } from './Catalog';

export function Meetings() {
  return (
    <Catalog<Meeting, MeetingInput>
      path="/meetings"
      title="Meetings"
      noun="meeting"
      compare={(left, right) => left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name)}
      summarize={(row) => formatTime(row.startTime) + ' · ' + row.durationMinutes + ' min'}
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
