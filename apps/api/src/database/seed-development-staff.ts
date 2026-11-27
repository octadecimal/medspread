import { randomUUID } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { availableAccountUsername } from '../patients/patient-username';
import { StaffMemberEntity } from '../requests/request.entities';
import { MutationReceiptEntity, readReceipt } from './versioned-write';

async function seedStaff(manager: EntityManager, route: string, jobTitles: string[]) {
  const input = { idempotencyKey: route };
  if (await readReceipt<null>(manager, route, input) !== undefined) return;
  for (const jobTitle of jobTitles) {
    const name = 'Test ' + jobTitle;
    const username = await availableAccountUsername(manager, name, 'staff');
    await manager.insert(StaffMemberEntity, { id: randomUUID(), name, username, jobTitle });
  }
  await manager.insert(MutationReceiptEntity, {
    key: input.idempotencyKey, request: JSON.stringify([route, input]), response: 'null',
  });
}

export async function seedDevelopmentStaff(manager: EntityManager) {
  await seedStaff(manager, 'debug:seed-staff', ['Doctor', 'Nurse', 'Tech', 'Therapist', 'Kitchen']);
  await seedStaff(manager, 'debug:seed-staff:case-manager', ['Case Manager']);
}
