import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import type {
  CareRequest, CareRequestInput, CareRequestResponse, IdempotentWrite, MealReplacementInput, RequestRecipient,
  RequestStatus, StaffMember, VisitorRequest,
} from '@medspread/contracts';
import { ConflictException, Inject, Injectable, NotFoundException, type MessageEvent } from '@nestjs/common';
import { Subject, filter, map } from 'rxjs';
import { DataSource, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { idempotentWrite } from '../database/versioned-write';
import { clinicSettings } from '../days/days.service';
import { availableAccountUsername } from '../patients/patient-username';
import { findPatient, requireActivePatient } from '../patients/patients.service';
import { localDateAt } from '../scheduling/schedule-time';
import { CareRequestEntity, StaffMemberEntity, VisitationRequestEntity } from './request.entities';

type Owner = 'patient_id' | 'recipient_id' | 'staff';
type RequestRow = Pick<CareRequestEntity, 'id' | 'createdAt'> & { patientName: string } & (
  { recipientId: string; name: string; jobTitle: string; message: string; visitorName: null; status: RequestStatus }
  | (Required<MealReplacementInput> & { recipientId: null; visitorName: null; status: RequestStatus })
  | (Omit<VisitorRequest, 'over18'> & { recipientId: null; over18: 0 | 1 })
);

async function queueRequestNotification(manager: EntityManager, id: string, status: RequestStatus) {
  const now = Date.now();
  await manager.query('DELETE FROM request_notification WHERE expires_at <= ?', [now]);
  await manager.query('INSERT INTO request_notification (request_id, status, expires_at) VALUES (?, ?, ?)',
    [id, status, now + 15 * 60_000]);
}

function recipient({ id, name, jobTitle }: RequestRecipient): RequestRecipient {
  return { id, name, jobTitle };
}

async function readRequests(manager: EntityManager, owner: Owner, ownerId: string, id?: string, messagesOnly = false): Promise<CareRequest[]> {
  const scope = owner === 'staff' ? '(r.recipient_id = ? OR r.recipient_id IS NULL)' : `r.${owner} = ?`;
  const rows: RequestRow[] = await manager.query(`
    SELECT r.id, r.message, r.status, r.created_at AS createdAt, p.name AS patientName,
      r.recipient_id AS recipientId, s.name, s.job_title AS jobTitle, r.meal_date AS mealDate, r.meal, r.notes,
      r.visitor_name AS visitorName, r.relation, r.over_18 AS over18,
      r.visitation_id AS parentId, r.visitation_position AS position
    FROM care_request r
    JOIN patient p ON p.id = r.patient_id
    LEFT JOIN staff_member s ON s.id = r.recipient_id
    WHERE ${scope} ${messagesOnly ? 'AND r.recipient_id IS NOT NULL' : ''} ${id ? 'AND r.id = ?' : ''}
    ORDER BY r.created_at DESC, r.id DESC
  `, id ? [ownerId, id] : [ownerId]);
  return rows.map((row) => {
    const { id, status, createdAt, patientName } = row;
    const common = { id, status, createdAt, patientName };
    if (row.visitorName !== null) {
      const { visitorName, relation, over18, parentId, position } = row;
      return { ...common, status: row.status, visitorName, relation, over18: over18 === 1, parentId, position };
    }
    return row.recipientId === null
      ? { ...common, mealDate: row.mealDate, meal: row.meal, notes: row.notes }
      : { ...common, message: row.message, recipient: { id: row.recipientId, name: row.name, jobTitle: row.jobTitle } };
  });
}

@Injectable()
export class RequestsService {
  // shortcut: live signals share the API process with the SQLite writer; use shared delivery for multiple API processes.
  private readonly changes = new Subject<{ patient_id: string; recipient_id: string | null }>();

  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  directory(): Promise<StaffMember[]> {
    return onConnection(this.database, () => this.database.manager.find(StaffMemberEntity, {
      order: { name: 'ASC', username: 'ASC' },
    }));
  }

  async recipients(): Promise<RequestRecipient[]> {
    return (await this.directory()).map(recipient);
  }

  mealDefaults() {
    return onConnection(this.database, async () => {
      const { timezone } = await clinicSettings(this.database.manager);
      const today = localDateAt(Date.now(), timezone);
      return { mealDate: Temporal.PlainDate.from(today).add({ days: 1 }).toString() };
    });
  }

  addStaff(input: Pick<StaffMember, 'name' | 'jobTitle'> & IdempotentWrite): Promise<StaffMember> {
    return idempotentWrite(this.database, 'staff:create', input, async (manager) => {
      const { name, jobTitle } = input;
      const username = await availableAccountUsername(manager, name, 'staff');
      const member = { id: randomUUID(), username, name, jobTitle };
      await manager.insert(StaffMemberEntity, member);
      return member;
    });
  }

  list(owner: Owner, id: string, messagesOnly = false) {
    return onConnection(this.database, async () => {
      if (owner === 'patient_id') requireActivePatient(await findPatient(this.database.manager, id));
      return readRequests(this.database.manager, owner, id, undefined, messagesOnly);
    });
  }

  events(owner: Owner, id: string) {
    return this.changes.pipe(
      filter((change) => owner === 'staff'
        ? change.recipient_id === null || change.recipient_id === id
        : change[owner] === id),
      map((): MessageEvent => ({ type: 'changed', data: '' })),
    );
  }

  async send(patientId: string, input: CareRequestInput & IdempotentWrite): Promise<CareRequestResponse> {
    let inserted = false;
    const result = await idempotentWrite<CareRequestResponse>(this.database, 'care-request:send:' + patientId, input, async (manager) => {
      const patient = await findPatient(manager, patientId);
      requireActivePatient(patient);
      const record = { id: randomUUID(), patientId, createdAt: new Date().toISOString(), status: 'sent' as const };
      const { id, createdAt, status } = record;
      const common = { id, createdAt, status, patientName: patient.name };
      if ('visitors' in input || 'visitorName' in input) {
        const people = 'visitors' in input ? input.visitors : [input];
        const visitors = people.map(({ visitorName, relation, over18 }, position) => ({
          ...common, id: people.length === 1 ? id : randomUUID(), visitorName, relation, over18, parentId: id, position,
        }));
        await manager.insert(VisitationRequestEntity, { id, patientId, createdAt });
        await manager.insert(CareRequestEntity, visitors.map((visitor) => ({ ...visitor, patientId })));
        inserted = true;
        return 'visitors' in input ? { id, patientName: patient.name, createdAt, visitors }
          : { ...common, visitorName: input.visitorName, relation: input.relation, over18: input.over18 };
      }
      if ('meal' in input) {
        const { mealDate, meal, notes = '' } = input;
        await manager.insert(CareRequestEntity, { ...record, mealDate, meal, notes });
        inserted = true;
        return { ...common, mealDate, meal, notes };
      }
      const { recipientId, message } = input;
      const staff = await manager.findOneBy(StaffMemberEntity, { id: recipientId });
      if (!staff) throw new NotFoundException('Staff member not found.');
      await manager.insert(CareRequestEntity, { ...record, recipientId, message });
      await queueRequestNotification(manager, id, status);
      inserted = true;
      return { ...common, recipient: recipient(staff), message };
    }, async (manager) => requireActivePatient(await findPatient(manager, patientId)));
    if (inserted) this.changes.next({ patient_id: patientId, recipient_id: 'recipientId' in input ? input.recipientId : null });
    return result;
  }

  async updateStatus(staffId: string, id: string, status: Exclude<RequestStatus, 'sent'>): Promise<CareRequest> {
    const { item, patientId, recipientId } = await onConnection(this.database, () => this.database.transaction(async (manager) => {
      const [item] = await readRequests(manager, 'staff', staffId, id);
      if (!item) throw new NotFoundException('Request not found.');
      const visitorDecision = status === 'approved' || status === 'rejected';
      const updated = 'visitorName' in item
        ? visitorDecision ? { ...item, status } : undefined
        : visitorDecision ? undefined : { ...item, status };
      if (!updated) throw new ConflictException('That status is unavailable for this request.');
      if (item.status === status) return { item };
      const previous = status === 'completed' ? 'in-progress' : 'sent';
      if (item.status !== previous) throw new ConflictException('This request has changed. Refresh to see its current status.');
      const { patientId, recipientId } = await manager.findOneByOrFail(CareRequestEntity, { id });
      await manager.update(CareRequestEntity, { id }, { status });
      await queueRequestNotification(manager, id, status);
      return { item: updated, patientId, recipientId };
    }));
    if (patientId !== undefined) this.changes.next({ patient_id: patientId, recipient_id: recipientId });
    return item;
  }
}
