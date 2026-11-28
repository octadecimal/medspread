import type { groupAttendanceStatuses, MeetingInput, VersionedWrite } from './index';

export type GroupAttendanceStatus = typeof groupAttendanceStatuses[number];

export interface GroupAttendance {
  status: GroupAttendanceStatus;
  version: number;
}

export interface GroupAttendanceWrite extends VersionedWrite {
  sessionId: string;
  expectedDayVersion: number;
  status: GroupAttendanceStatus;
}

export interface GroupParticipant {
  assignmentId: string;
  patientId: string;
  patientName: string;
  dayVersion: number;
  attendance: GroupAttendance | null;
}

export interface GroupSession extends MeetingInput {
  id: string;
  meetingId: string;
  date: string;
  timezone: string;
  participants: GroupParticipant[];
}
