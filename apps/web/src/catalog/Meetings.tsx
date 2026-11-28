import { useState } from 'react';
import type { Meeting, MeetingInput } from '@medspread/contracts';
import { ScheduledEvents } from '../events/ScheduledEvents';
import { formatWindow, TimeField } from '../time';
import { MeetingWeekdayFields, meetingWeekdayLabel, readMeeting } from './meeting-fields';
import { Catalog } from './Catalog';

function meetingWindow(start: string, durationMinutes: number) {
  const [hour, minute] = start.split(':').map(Number);
  const endMinutes = (hour! * 60 + minute! + durationMinutes % 1440) % 1440;
  const end = String(Math.floor(endMinutes / 60)).padStart(2, '0') + ':' + String(endMinutes % 60).padStart(2, '0');
  return formatWindow({ start, end });
}

function compareMeetings(left: Pick<Meeting, 'startTime' | 'name'>, right: Pick<Meeting, 'startTime' | 'name'>) {
  return left.startTime.localeCompare(right.startTime) || left.name.localeCompare(right.name);
}

export function Meetings() {
  const [templateRevision, setTemplateRevision] = useState(0);
  return <>
    <ScheduledEvents onTemplateSaved={() => setTemplateRevision((revision) => revision + 1)} />
    <Catalog<Meeting, MeetingInput>
      path="/meetings"
      title="Event templates"
      headingLevel={2}
      allowCreate={false}
      revision={templateRevision}
      noun="event"
      compare={compareMeetings}
      summarize={(row) => meetingWindow(row.startTime, row.durationMinutes) + ' · ' + meetingWeekdayLabel(row.weekdays)}
      readForm={readMeeting}
      renderEditor={({ row, errors, renderForm }) => renderForm(
        <div className="fields">
          <label>Name<input name="name" defaultValue={row?.name} required /></label>
          <TimeField label="Start time" name="startTime" defaultValue={row?.startTime} required />
          <label>Duration (minutes)<input name="durationMinutes" type="number" min="1" defaultValue={row?.durationMinutes} required /></label>
          <MeetingWeekdayFields weekdays={row?.weekdays} errors={errors} />
        </div>
      )}
    />
  </>;
}
