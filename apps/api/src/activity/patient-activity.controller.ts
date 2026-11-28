import type { PatientActivityEntry, PatientActivityPage } from '@medspread/contracts';
import { Controller, Get, Inject, Param, Query } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { z } from 'zod';
import { StaffId, StaffOnly } from '../auth/auth.guard';
import { onConnection } from '../database/connection-queue';
import { findPatient } from '../patients/patients.service';
import { idSchema, parseBody } from '../validation';

const pageInput = z.coerce.number().int().min(1).max(1_000_000).default(1);
const pageSize = 50;

@Controller('patients/:id/activity')
export class PatientActivityController {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  @Get()
  @StaffOnly()
  list(@Param('id') id: string, @StaffId() staffId: string, @Query('page') pageQuery: unknown): Promise<PatientActivityPage> {
    const patientId = parseBody(idSchema, id, 'patientId');
    const page = parseBody(pageInput, pageQuery, 'page');
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      await findPatient(manager, patientId);
      const rows: { entry: string }[] = await manager.query(`
        SELECT json_object('kind', 'schedule', 'id', a.id, 'recordedAt', a.recorded_at,
          'dayDate', day.date, 'action', a.action, 'obligationId', a.obligation_id) AS entry,
          a.recorded_at AS recordedAt, a.id AS id, 0 AS sequence
        FROM patient_schedule_activity a
        JOIN day_plan day ON day.id = a.day_id
        WHERE a.patient_id = ?
        UNION ALL
        SELECT json_object('kind', 'administration', 'id', event.id, 'recordedAt', event.recorded_at,
          'eventKind', event.kind, 'obligationId', dose.id, 'dayDate', day.date, 'timezone', day.timezone,
          'status', event.status, 'occurredAt', event.occurred_at, 'staffDisplayName', event.staff_display_name,
          'medicationName', event.correction_medication_name,
          'ordinal', dose.ordinal),
          event.recorded_at, event.id, event.sequence
        FROM day_plan day
        JOIN day_medication med ON med.day_id = day.id
        JOIN dose_obligation dose ON dose.day_medication_id = med.id
        JOIN administration_event event ON event.obligation_id = dose.id
        WHERE day.patient_id = ?
        UNION ALL
        SELECT CASE WHEN r.recipient_id IS NULL THEN json_object('kind', 'meal-request', 'id', r.id, 'recordedAt', r.created_at,
            'meal', r.meal, 'mealDate', r.meal_date, 'notes', r.notes, 'status', r.status)
          ELSE json_object('kind', 'message-request', 'id', r.id, 'recordedAt', r.created_at,
            'message', r.message, 'status', r.status)
          END,
          r.created_at, r.id, 0
        FROM care_request r
        WHERE r.patient_id = ? AND r.visitor_name IS NULL AND (r.recipient_id = ? OR r.recipient_id IS NULL)
        UNION ALL
        SELECT json_object('kind', 'visitor-request', 'id', v.id, 'recordedAt', v.created_at, 'visitors', (
          SELECT json_group_array(json_object('id', r.id, 'visitorName', r.visitor_name, 'relation', r.relation,
            'over18', json(CASE r.over_18 WHEN 1 THEN 'true' ELSE 'false' END), 'status', r.status) ORDER BY r.visitation_position)
          FROM care_request r WHERE r.visitation_id = v.id
        )), v.created_at, v.id, 0
        FROM visitation_request v WHERE v.patient_id = ?
        ORDER BY recordedAt DESC, sequence DESC, id DESC
        LIMIT ? OFFSET ?
      `, [patientId, patientId, patientId, staffId, patientId, pageSize + 1, (page - 1) * pageSize]);
      return {
        entries: rows.slice(0, pageSize).map(({ entry }) => JSON.parse(entry) as PatientActivityEntry),
        hasMore: rows.length > pageSize,
      };
    });
  }
}
