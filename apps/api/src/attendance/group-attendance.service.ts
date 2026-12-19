import { createHash } from 'node:crypto';
import type { GroupAttendance, GroupAttendanceWrite, GroupSession, MeetingInput } from '@medspread/contracts';
import { ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { checkVersion, idempotentWrite, versionConflict } from '../database/versioned-write';
import { DayMeetingEntity, DayPlanEntity } from '../days/day.entities';
import { PatientEntity } from '../patients/patient.entities';
import { findPatient, requireActivePatient } from '../patients/patients.service';
import { GroupAttendanceEntity } from './group-attendance.entity';

export function sessionId(meetingId: string, { date, timezone }: Pick<DayPlanEntity, 'date' | 'timezone'>, rules: MeetingInput) {
  return createHash('sha256').update(JSON.stringify([meetingId, date, timezone, rules.startTime, rules.durationMinutes])).digest('hex');
}

type AssignmentRow = Pick<DayPlanEntity, 'date' | 'timezone' | 'patientId'> & {
  assignmentId: string;
  meetingId: string;
  rules: string;
  dayVersion: number;
  patientName: string;
};

@Injectable()
export class GroupAttendanceService {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  list(date: string): Promise<GroupSession[]> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const assignments = await manager.createQueryBuilder(DayMeetingEntity, 'assignment')
        .innerJoin(DayPlanEntity, 'day', 'day.id = assignment.dayId')
        .innerJoin(PatientEntity, 'patient', 'patient.id = day.patientId')
        .where('day.date = :date AND assignment.rules IS NOT NULL AND patient.archivedAt IS NULL', { date })
        .select('assignment.id', 'assignmentId').addSelect('assignment.meetingId', 'meetingId').addSelect('assignment.rules', 'rules')
        .addSelect('day.date', 'date').addSelect('day.timezone', 'timezone').addSelect('day.version', 'dayVersion')
        .addSelect('patient.id', 'patientId').addSelect('patient.name', 'patientName')
        .orderBy('patient.name').addOrderBy('patient.id').getRawMany<AssignmentRow>();
      const attendance = await manager.findBy(GroupAttendanceEntity, { date });
      const outcomes = new Map(attendance.map(({ assignmentId, sessionId, status, version }) =>
        [assignmentId + ':' + sessionId, { status, version }]));
      const sessions = new Map<string, GroupSession>();
      for (const assignment of assignments) {
        const { assignmentId, meetingId, timezone, patientId, patientName, dayVersion } = assignment;
        const rules = JSON.parse(assignment.rules) as MeetingInput;
        const id = sessionId(meetingId, assignment, rules);
        const session = sessions.get(id) ?? { id, meetingId, date, timezone, ...rules, participants: [] };
        session.participants.push({ assignmentId, patientId, patientName, dayVersion, attendance: outcomes.get(assignmentId + ':' + id) ?? null });
        sessions.set(id, session);
      }
      return [...sessions.values()].sort((a, b) => a.startTime.localeCompare(b.startTime)
        || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    });
  }

  save(assignmentId: string, input: GroupAttendanceWrite): Promise<GroupAttendance> {
    return idempotentWrite(this.database, 'group-attendance:' + assignmentId, input, async (manager) => {
      const assignment = await manager.findOneBy(DayMeetingEntity, { id: assignmentId });
      if (!assignment?.rules) throw new ConflictException('This group assignment is no longer available.');
      const day = await manager.findOneByOrFail(DayPlanEntity, { id: assignment.dayId });
      requireActivePatient(await findPatient(manager, day.patientId));
      const id = sessionId(assignment.meetingId, day, assignment.rules);
      if (day.version !== input.expectedDayVersion || id !== input.sessionId) {
        versionConflict(day.version, 'The group assignment has changed. Reload and review the current session.');
      }
      const where = { assignmentId, sessionId: id };
      const current = await manager.findOneBy(GroupAttendanceEntity, where);
      const version = current?.version ?? 0;
      checkVersion(version, input.expectedVersion);
      const outcome = { status: input.status, version: version + 1 };
      const { startTime, durationMinutes } = assignment.rules;
      await manager.save(GroupAttendanceEntity, { ...where, ...outcome, date: day.date, timezone: day.timezone, startTime, durationMinutes });
      return outcome;
    });
  }
}
