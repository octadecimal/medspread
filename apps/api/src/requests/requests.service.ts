import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import type {
  CareRequest, CareRequestInput, IdempotentWrite, MealReplacementInput, RequestRecipient, RequestStatus, StaffMember,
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
import { CareRequestEntity, StaffMemberEntity } from './request.entities';

type Owner = 'patient_id' | 'recipient_id' | 'staff';
type RequestRow = Pick<CareRequestEntity, 'id' | 'status' | 'createdAt'> & { patientName: string } & (
  { recipientId: string; name: string; jobTitle: string; message: string; meal: null }
  | (Required<MealReplacementInput> & { recipientId: null })
);

function recipient({ id, name, jobTitle }: RequestRecipient): RequestRecipient {
  return { id, name, jobTitle };
}

async function readRequests(manager: EntityManager, owner: Owner, ownerId: string, id?: string, messagesOnly = false): Promise<CareRequest[]> {
  const scope = owner === 'staff' ? '(r.recipient_id = ? OR r.recipient_id IS NULL)' : `r.${owner} = ?`;
  const rows: RequestRow[] = await manager.query(`
    SELECT r.id, r.message, r.status, r.created_at AS createdAt, p.name AS patientName,
      r.recipient_id AS recipientId, s.name, s.job_title AS jobTitle, r.meal_date AS mealDate, r.meal, r.notes
    FROM care_request r
    JOIN patient p ON p.id = r.patient_id
    LEFT JOIN staff_member s ON s.id = r.recipient_id
    WHERE ${scope} ${messagesOnly ? 'AND r.recipient_id IS NOT NULL' : ''} ${id ? 'AND r.id = ?' : ''}
    ORDER BY r.created_at DESC, r.id DESC
  `, id ? [ownerId, id] : [ownerId]);
  return rows.map((row) => {
    const { id, status, createdAt, patientName } = row;
    const common = { id, status, createdAt, patientName };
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

  async send(patientId: string, input: CareRequestInput & IdempotentWrite): Promise<CareRequest> {
    let inserted = false;
    const result = await idempotentWrite<CareRequest>(this.database, 'care-request:send:' + patientId, input, async (manager) => {
      const patient = await findPatient(manager, patientId);
      requireActivePatient(patient);
      const record = { id: randomUUID(), patientId, createdAt: new Date().toISOString(), status: 'sent' as const };
      const { id, createdAt, status } = record;
      const common = { id, createdAt, status, patientName: patient.name };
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
      if (item.status === status) return { item };
      const previous = status === 'in-progress' ? 'sent' : 'in-progress';
      if (item.status !== previous) throw new ConflictException('This request has changed. Refresh to see its current status.');
      const { patientId, recipientId } = await manager.findOneByOrFail(CareRequestEntity, { id });
      await manager.update(CareRequestEntity, { id }, { status });
      return { item: { ...item, status }, patientId, recipientId };
    }));
    if (patientId !== undefined) this.changes.next({ patient_id: patientId, recipient_id: recipientId });
    return item;
  }
}
