import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { MyDay, MyDayItem, RegimenMedication } from '@medspread/contracts';
import { DataSource, IsNull } from 'typeorm';
import { readRecordedAdministrations } from '../administrations/administration.reads';
import { onConnection } from '../database/connection-queue';
import { PatientEntity } from '../patients/patient.entities';
import { iso, localDateAt, occurrences, sameTimeZone } from '../scheduling/schedule-time';
import { DayPlanEntity } from './day.entities';
import { clinicSettings, readDay } from './days.service';

type MedicationItem = Extract<MyDayItem, { kind: 'medication' }>;

function medicationItem(
  id: string, { rules: { name, strengthForm, doseInstructions } }: RegimenMedication,
  status: MedicationItem['status'], scheduledAt: string | null, occurredAt: string | null,
): MedicationItem {
  return { kind: 'medication', id, name, strengthForm, doseInstructions, status, scheduledAt, occurredAt };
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
      const plan = day?.scheduleStatus === 'approved' && sameTimeZone(day.timezone, timezone)
        ? await readDay(manager, day, patient) : null;
      const approved = plan !== null && !plan.needsRefresh;
      const records = await readRecordedAdministrations(manager, patientId, date);
      const medications = new Map(records.map(({ id, medication, status, scheduledAt, occurredAt }) =>
        [id, medicationItem(id, JSON.parse(medication) as RegimenMedication, status, scheduledAt, occurredAt)]));
      const items: MyDayItem[] = [];

      if (approved) {
        const { meetings, obligations } = plan;
        for (const { id, medication, status, currentPlannedAt } of obligations) {
          if (currentPlannedAt && (status === 'pending' || status === 'delayed' || status === 'cancelled')) {
            medications.set(id, medicationItem(id, medication, status, currentPlannedAt, null));
          }
        }
        for (const { id, rules: { name, startTime, durationMinutes } } of meetings) {
          for (const start of occurrences(plan, startTime)) {
            items.push({ kind: 'meeting', id: id + start.offset, name, scheduledAt: iso(start.epochMilliseconds), durationMinutes });
          }
        }
      }

      items.push(...medications.values());
      items.sort((a, b) => itemTime(a) - itemTime(b) || a.id.localeCompare(b.id));
      return {
        date, timezone,
        scheduleStatus: approved ? 'approved' : 'unavailable',
        items,
      };
    });
  }
}
