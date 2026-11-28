import type { EntityManager } from 'typeorm';
import { StaffMemberEntity } from '../requests/request.entities';
import { PatientEntity } from './patient.entities';

export const ADMIN_USERNAME = 'admin';

export function allocatePatientUsername(name: string, used: ReadonlySet<string>, fallback = 'patient') {
  const base = name.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)?.join('.') || fallback;
  let username = base;
  for (let suffix = 2; username === ADMIN_USERNAME || used.has(username); suffix++) username = base + suffix;
  return username;
}

export async function usedAccountUsernames(manager: EntityManager) {
  const patients = await manager.find(PatientEntity, { select: { username: true } });
  const staff = await manager.find(StaffMemberEntity, { select: { username: true } });
  return new Set([...patients, ...staff].map(({ username }) => username));
}

export async function availableAccountUsername(manager: EntityManager, name: string, role: 'patient' | 'staff') {
  return allocatePatientUsername(name, await usedAccountUsernames(manager), role);
}
