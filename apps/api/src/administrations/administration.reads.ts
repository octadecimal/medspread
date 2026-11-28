import type { AdministrationStatus, HandoffCorrection, ReceivedAdministration, RegimenMedication, ScheduleActualAdministration } from '@medspread/contracts';
import { In, type EntityManager } from 'typeorm';
import { DayMedicationEntity, DayPlanEntity, DoseObligationEntity } from '../days/day.entities';
import { PatientEntity } from '../patients/patient.entities';
import { AdministrationEventEntity } from './administration.entities';

export function readHandoffCorrections(manager: EntityManager, since: string, now: string): Promise<HandoffCorrection[]> {
  return manager.query(`
    SELECT event.id, event.obligation_id AS obligationId, patient.id AS patientId, patient.name AS patientName,
      owner.date AS dayDate, dose.ordinal, event.correction_medication_name AS medicationName,
      event.correction_strength_form AS strengthForm,
      previous.status AS previousStatus, previous.occurred_at AS previousOccurredAt,
      event.status, event.occurred_at AS occurredAt, event.recorded_at AS recordedAt
    FROM administration_event event
    JOIN administration_event previous ON previous.id = event.supersedes_event_id
    JOIN dose_obligation dose ON dose.id = event.obligation_id
    JOIN day_medication med ON med.id = dose.day_medication_id
    JOIN day_plan owner ON owner.id = med.day_id
    JOIN patient ON patient.id = owner.patient_id
    WHERE event.kind = 'correction' AND event.recorded_at BETWEEN ? AND ?
    ORDER BY event.recorded_at DESC, dose.id, event.sequence DESC
  `, [since, now]);
}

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
    .addSelect('event.occurred_at', 'occurredAt').addSelect('owner.date', 'ownerDate')
    .andWhere("event.status != 'pending' AND (owner.date = :date OR event.receiving_date = :date)", { date })
    .getRawMany<{
      id: string; medication: string; status: Exclude<AdministrationStatus, 'pending'>;
      scheduledAt: string | null; occurredAt: string | null; ownerDate: string;
    }>();
}
