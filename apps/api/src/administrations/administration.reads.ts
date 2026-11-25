import type { ReceivedAdministration, RegimenMedication, ScheduleActualAdministration } from '@medspread/contracts';
import type { EntityManager } from 'typeorm';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { AdministrationEventEntity } from './administration.entities';

function effectiveGiven(manager: EntityManager, patientId: string) {
  return manager.createQueryBuilder(AdministrationEventEntity, 'event')
    .innerJoin(DoseObligationEntity, 'dose', 'dose.id = event.obligation_id')
    .innerJoin(DayMedicationEntity, 'med', 'med.id = dose.day_medication_id')
    .innerJoin(DayPlanEntity, 'owner', 'owner.id = med.day_id')
    .select('event.id', 'eventId').addSelect('event.obligation_id', 'obligationId')
    .addSelect('event.occurred_at', 'occurredAt').addSelect('event.receiving_date', 'receivingDate')
    .where("owner.patient_id = :patientId AND dose.status = 'given' AND event.status = 'given'", { patientId })
    .andWhere('NOT EXISTS (SELECT 1 FROM administration_event successor WHERE successor.supersedes_event_id = event.id)');
}

export function readEffectiveGiven(manager: EntityManager, patientId: string, dayId: string) {
  return effectiveGiven(manager, patientId).andWhere('owner.id = :dayId', { dayId }).getRawMany<ScheduleActualAdministration>();
}

export async function readReceivedAdministrations(manager: EntityManager, day: DayPlanEntity): Promise<ReceivedAdministration[]> {
  const rows = await effectiveGiven(manager, day.patientId)
    .andWhere('event.receiving_date = :date AND owner.id != :id', { date: day.date, id: day.id })
    .addSelect('owner.id', 'ownerDayId').addSelect('dose.medication', 'medication')
    .orderBy('event.occurredAt', 'ASC').addOrderBy('event.id', 'ASC')
    .getRawMany<Omit<ReceivedAdministration, 'medication'> & { medication: string }>();
  return rows.map((row) => ({ ...row, medication: JSON.parse(row.medication) as RegimenMedication }));
}
