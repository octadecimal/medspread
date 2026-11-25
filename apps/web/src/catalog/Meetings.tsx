import type { Meeting, MeetingInput } from '@medspread/contracts';
import { Catalog } from './Catalog';

export function Meetings() {
  return (
    <Catalog<Meeting, MeetingInput>
      path="/meetings"
      title="Meetings"
      noun="meeting"
      summarize={(row) => `${row.startTime} · ${row.durationMinutes} min`}
      readForm={(form) => ({
        name: String(form.get('name')),
        startTime: String(form.get('startTime')),
        durationMinutes: Number(form.get('durationMinutes')),
      })}
      renderFields={(row) => (
        <div className="fields">
          <label>Name<input name="name" defaultValue={row?.name} required /></label>
          <label>Start time<input name="startTime" type="time" defaultValue={row?.startTime} required /></label>
          <label>Duration (minutes)<input name="durationMinutes" type="number" min="1" defaultValue={row?.durationMinutes} required /></label>
        </div>
      )}
    />
  );
}
