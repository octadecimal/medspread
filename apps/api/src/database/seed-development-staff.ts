import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { availableAccountUsername } from '../patients/patient-username';
import { StaffMemberEntity } from '../requests/request.entities';
import { MutationReceiptEntity, readReceipt } from './versioned-write';

const route = 'debug:seed-staff';
const input = { idempotencyKey: route };

export async function seedDevelopmentStaff(manager: EntityManager) {
  if (await readReceipt<null>(manager, route, input) !== undefined) return;
  for (const jobTitle of ['Doctor', 'Nurse', 'Tech', 'Therapist', 'Kitchen']) {
    const name = 'Test ' + jobTitle;
    const username = await availableAccountUsername(manager, name, 'staff');
    await manager.insert(StaffMemberEntity, { id: randomUUID(), name, username, jobTitle });
  }
  await manager.insert(MutationReceiptEntity, {
    key: input.idempotencyKey, request: JSON.stringify([route, input]), response: 'null',
  });
}
