import type { AdministrationStatus, ReceivedAdministration, RegimenMedication, ScheduleActualAdministration } from '@medspread/contracts';
import { In, type EntityManager } from 'typeorm';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { PatientEntity } from '../patients/patient.entities';
import { AdministrationEventEntity } from './administration.entities';

function effectiveAdministrations(manager: EntityManager, patientId?: string) {
  const query = manager.createQueryBuilder(AdministrationEventEntity, 'event')
    .innerJoin(DoseObligationEntity, 'dose', 'dose.id = event.obligation_id')
    .innerJoin(DayMedicationEntity, 'med', 'med.id = dose.day_medication_id')
    .innerJoin(DayPlanEntity, 'owner', 'owner.id = med.day_id')
    .where('dose.status = event.status')
    .andWhere('NOT EXISTS (SELECT 1 FROM administration_event successor WHERE successor.supersedes_event_id = event.id)');
  return patientId ? query.andWhere('owner.patient_id = :patientId', { patientId }) : query;
}

function effectiveGiven(manager: EntityManager, patientId?: string) {
  return effectiveAdministrations(manager, patientId)
    .select('event.id', 'eventId').addSelect('event.obligation_id', 'obligationId')
    .addSelect('event.occurred_at', 'occurredAt').addSelect('event.receiving_date', 'receivingDate')
    .andWhere("event.status = 'given'");
}

export function readEffectiveGiven(manager: EntityManager, patientId: string, dayId: string) {
  return effectiveGiven(manager, patientId).andWhere('owner.id = :dayId', { dayId }).getRawMany<ScheduleActualAdministration>();
}

export async function readGivenDosesOnDate(manager: EntityManager, patientId: string, date: string) {
  const events = await effectiveGiven(manager, patientId).andWhere('event.receiving_date = :date', { date })
    .addSelect('owner.id', 'ownerDayId').getRawMany<Omit<ReceivedAdministration, 'medication'>>();
  if (events.length === 0) return [];
  const occurrences = new Map(events.map(({ obligationId, occurredAt, ownerDayId }) => [obligationId, { occurredAt, ownerDayId }]));
  const doses = await manager.findBy(DoseObligationEntity, { id: In([...occurrences.keys()]) });
  return doses.map((dose) => ({ dose, ...occurrences.get(dose.id)! }));
}

export function readReceivedAdministrationIds(manager: EntityManager, date: string, patientId?: string) {
  return effectiveGiven(manager, patientId)
    .innerJoin(PatientEntity, 'patient', 'patient.id = owner.patient_id AND patient.archived_at IS NULL')
    .andWhere('event.receiving_date = :date AND owner.date != :date', { date })
    .select('owner.patient_id', 'patientId').addSelect('event.obligation_id', 'obligationId')
    .getRawMany<{ patientId: string; obligationId: string }>();
}

export async function readReceivedAdministrations(manager: EntityManager, day: DayPlanEntity): Promise<ReceivedAdministration[]> {
  const rows = await effectiveGiven(manager, day.patientId)
    .andWhere('event.receiving_date = :date AND owner.id != :id', { date: day.date, id: day.id })
    .addSelect('owner.id', 'ownerDayId').addSelect('dose.medication', 'medication')
    .orderBy('event.occurredAt', 'ASC').addOrderBy('event.id', 'ASC')
    .getRawMany<Omit<ReceivedAdministration, 'medication'> & { medication: string }>();
  return rows.map((row) => ({ ...row, medication: JSON.parse(row.medication) as RegimenMedication }));
}

export function readRecordedAdministrations(manager: EntityManager, patientId: string, date: string) {
  return effectiveAdministrations(manager, patientId)
    .select('dose.id', 'id').addSelect('dose.medication', 'medication').addSelect('event.status', 'status')
    .addSelect("CASE WHEN owner.schedule_status != 'draft' THEN event.planned_at END", 'scheduledAt')
    .addSelect('event.occurred_at', 'occurredAt')
    .andWhere("event.status != 'pending' AND (owner.date = :date OR event.receiving_date = :date)", { date })
    .getRawMany<{
      id: string; medication: string; status: Exclude<AdministrationStatus, 'pending'>;
      scheduledAt: string | null; occurredAt: string | null;
    }>();
}
