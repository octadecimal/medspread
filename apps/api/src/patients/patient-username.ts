import type { EntityManager } from 'typeorm';
import { PatientEntity } from './patient.entities';

export const ADMIN_USERNAME = 'admin';

export function allocatePatientUsername(name: string, used: ReadonlySet<string>) {
  const base = name.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu)?.join('.') || 'patient';
  let username = base;
  for (let suffix = 2; username === ADMIN_USERNAME || used.has(username); suffix++) username = base + suffix;
  return username;
}

export async function availablePatientUsername(manager: EntityManager, name: string) {
  const patients = await manager.find(PatientEntity, { select: { username: true } });
  return allocatePatientUsername(name, new Set(patients.map(({ username }) => username)));
}
