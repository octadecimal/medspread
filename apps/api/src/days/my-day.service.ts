import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { MyDay, MyDayItem, RegimenMedication } from '@medspread/contracts';
import { DataSource, IsNull } from 'typeorm';
import { readRecordedAdministrations } from '../administrations/administration.reads';
import { onConnection } from '../database/connection-queue';
import { PatientEntity } from '../patients/patient.entities';
import { effectiveMedicationWindow, iso, localDateAt, meetingOccurrences } from '../scheduling/schedule-time';
import { DayPlanEntity } from './day.entities';
import { clinicSettings, readApprovedSchedule } from './days.service';

type MedicationItem = Extract<MyDayItem, { kind: 'medication' }>;

function medicationItem(
  id: string, { rules: { name, strengthForm, doseInstructions } }: RegimenMedication,
  status: MedicationItem['status'], scheduledAt: string | null, occurredAt: string | null,
  windowEndAt: string | null = null,
): MedicationItem {
  return { kind: 'medication', id, name, strengthForm, doseInstructions, status, scheduledAt, occurredAt, windowEndAt };
}

function itemTime(item: MyDayItem) {
  const time = item.scheduledAt ?? (item.kind === 'medication' ? item.occurredAt : null);
  return time ? Date.parse(time) : Infinity;
}

@Injectable()
export class MyDayService {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  today(patientId: string): Promise<MyDay> {
    return onConnection(this.database, async () => {
      const { manager } = this.database;
      const patient = await manager.findOneBy(PatientEntity, { id: patientId, archivedAt: IsNull() });
      if (!patient) {
        throw new UnauthorizedException();
      }
      const { timezone } = await clinicSettings(manager);
      const date = localDateAt(Date.now(), timezone);
      const day = await manager.findOneBy(DayPlanEntity, { patientId, date });
      const plan = await readApprovedSchedule(manager, day, patient, timezone);
      const records = await readRecordedAdministrations(manager, patientId, date);
      const medications = new Map(records.map(({ id, medication, status, scheduledAt, occurredAt, ownerDate }) => [id, {
        ...medicationItem(id, JSON.parse(medication) as RegimenMedication, status, scheduledAt, occurredAt),
        ...(status === 'given' && occurredAt && ownerDate !== date && { ownerDate }),
      }]));
      const items: MyDayItem[] = [];

      if (plan) {
        const { meetings, obligations } = plan;
        for (const { id, medication, status, currentPlannedAt } of obligations) {
          if (currentPlannedAt && (status === 'pending' || status === 'delayed' || status === 'cancelled')) {
            const window = status === 'cancelled' ? null
              : effectiveMedicationWindow(plan, medication.rules.allowedWindows, Date.parse(currentPlannedAt));
            medications.set(id, medicationItem(id, medication, status, currentPlannedAt, null, window ? iso(window.end) : null));
          }
        }
        for (const meeting of meetings) {
          const { name, durationMinutes } = meeting.rules;
          for (const { itemId, epochMilliseconds } of meetingOccurrences(plan, meeting)) {
            items.push({ kind: 'meeting', id: itemId, name, scheduledAt: iso(epochMilliseconds), durationMinutes });
          }
        }
      }

      items.push(...medications.values());
      items.sort((a, b) => itemTime(a) - itemTime(b) || a.id.localeCompare(b.id));
      return {
        ...(day && { dayId: day.id }),
        date, timezone,
        scheduleStatus: plan ? 'approved' : 'unavailable',
        items,
      };
    });
  }
}
