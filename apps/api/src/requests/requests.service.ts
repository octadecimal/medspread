import { randomUUID } from 'node:crypto';
import type { CareRequest, IdempotentWrite, RequestRecipient, RequestStatus, StaffMember } from '@medspread/contracts';
import { ConflictException, Inject, Injectable, NotFoundException, type MessageEvent } from '@nestjs/common';
import { Subject, filter, map } from 'rxjs';
import { DataSource, type EntityManager } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { idempotentWrite } from '../database/versioned-write';
import { availableAccountUsername } from '../patients/patient-username';
import { findPatient, requireActivePatient } from '../patients/patients.service';
import { CareRequestEntity, StaffMemberEntity } from './request.entities';

type Owner = 'patient_id' | 'recipient_id';
type RequestRow = Omit<CareRequest, 'recipient'> & { recipientId: string; name: string; jobTitle: string };

function recipient({ id, name, jobTitle }: RequestRecipient): RequestRecipient {
  return { id, name, jobTitle };
}

async function readRequests(manager: EntityManager, owner: Owner, ownerId: string, id?: string): Promise<CareRequest[]> {
  const rows: RequestRow[] = await manager.query(`
    SELECT r.id, r.message, r.status, r.created_at AS createdAt, p.name AS patientName,
      s.id AS recipientId, s.name, s.job_title AS jobTitle
    FROM care_request r
    JOIN patient p ON p.id = r.patient_id
    JOIN staff_member s ON s.id = r.recipient_id
    WHERE r.${owner} = ? ${id ? 'AND r.id = ?' : ''}
    ORDER BY r.created_at DESC, r.id DESC
  `, id ? [ownerId, id] : [ownerId]);
  return rows.map(({ recipientId, name, jobTitle, ...row }) => ({
    ...row, recipient: { id: recipientId, name, jobTitle },
  }));
}

@Injectable()
export class RequestsService {
  // shortcut: live signals share the API process with the SQLite writer; use shared delivery for multiple API processes.
  private readonly changes = new Subject<{ patient_id: string; recipient_id: string }>();

  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  directory(): Promise<StaffMember[]> {
    return onConnection(this.database, () => this.database.manager.find(StaffMemberEntity, {
      order: { name: 'ASC', username: 'ASC' },
    }));
  }

  async recipients(): Promise<RequestRecipient[]> {
    return (await this.directory()).map(recipient);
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

  list(owner: Owner, id: string) {
    return onConnection(this.database, async () => {
      if (owner === 'patient_id') requireActivePatient(await findPatient(this.database.manager, id));
      return readRequests(this.database.manager, owner, id);
    });
  }

  events(owner: Owner, id: string) {
    return this.changes.pipe(
      filter((change) => change[owner] === id),
      map((): MessageEvent => ({ type: 'changed', data: '' })),
    );
  }

  async send(patientId: string, input: { recipientId: string; message: string } & IdempotentWrite): Promise<CareRequest> {
    let inserted = false;
    const result = await idempotentWrite<CareRequest>(this.database, 'care-request:send:' + patientId, input, async (manager) => {
      const patient = await findPatient(manager, patientId);
      requireActivePatient(patient);
      const { recipientId, message } = input;
      const staff = await manager.findOneBy(StaffMemberEntity, { id: recipientId });
      if (!staff) throw new NotFoundException('Staff member not found.');
      const id = randomUUID();
      const createdAt = new Date().toISOString();
      const status = 'sent';
      await manager.insert(CareRequestEntity, { id, patientId, recipientId, message, createdAt, status });
      inserted = true;
      return { id, recipient: recipient(staff), patientName: patient.name, message, createdAt, status };
    }, async (manager) => requireActivePatient(await findPatient(manager, patientId)));
    if (inserted) this.changes.next({ patient_id: patientId, recipient_id: input.recipientId });
    return result;
  }

  async updateStatus(staffId: string, id: string, status: Exclude<RequestStatus, 'sent'>): Promise<CareRequest> {
    const { item, patientId } = await onConnection(this.database, () => this.database.transaction(async (manager) => {
      const [item] = await readRequests(manager, 'recipient_id', staffId, id);
      if (!item) throw new NotFoundException('Request not found.');
      if (item.status === status) return { item };
      const previous = status === 'in-progress' ? 'sent' : 'in-progress';
      if (item.status !== previous) throw new ConflictException('This request has changed. Refresh to see its current status.');
      const { patientId } = await manager.findOneByOrFail(CareRequestEntity, { id, recipientId: staffId });
      await manager.update(CareRequestEntity, { id, recipientId: staffId }, { status });
      return { item: { ...item, status }, patientId };
    }));
    if (patientId !== undefined) this.changes.next({ patient_id: patientId, recipient_id: staffId });
    return item;
  }
}
