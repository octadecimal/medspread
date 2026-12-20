import { ConflictException } from '@nestjs/common';
import type { IdempotentWrite, RevisionConflict } from '@medspread/contracts';
import { Column, Entity, PrimaryColumn, type DataSource, type EntityManager } from 'typeorm';
import { myDayChanges } from '../days/my-day-changes';
import { onConnection } from './connection-queue';

@Entity('mutation_receipt')
export class MutationReceiptEntity {
  @PrimaryColumn('text') key!: string;
  @Column('text') request!: string;
  @Column('text') response!: string;
}

export function versionConflict(currentVersion: number, message: string, code?: RevisionConflict['code']): never {
  throw new ConflictException({
    statusCode: 409, message, currentVersion, ...(code !== undefined && { code }),
  } satisfies RevisionConflict);
}

export function checkVersion(currentVersion: number, expectedVersion: number) {
  if (currentVersion !== expectedVersion) versionConflict(currentVersion, 'This record has changed. Reload and review the current revision.');
}

export async function readReceipt<T>(manager: EntityManager, route: string, input: IdempotentWrite): Promise<T | undefined> {
  const receipt = await manager.findOneBy(MutationReceiptEntity, { key: input.idempotencyKey });
  if (!receipt) return undefined;
  if (receipt.request !== JSON.stringify([route, input])) {
    throw new ConflictException('This idempotency key has already been used for a different request.');
  }
  return JSON.parse(receipt.response) as T;
}

export function idempotentWrite<T>(
  database: DataSource, route: string, input: IdempotentWrite,
  mutate: (manager: EntityManager, changed: (patientId: string, revoked?: true) => void) => Promise<T>,
  authorizeReplay?: (manager: EntityManager, receipt: T) => Promise<void>,
): Promise<T> {
  return onConnection(database, async () => {
    const changes = new Map<string, true | undefined>();
    const result = await database.transaction(async (manager) => {
      const receipt = await readReceipt<T>(manager, route, input);
      if (receipt !== undefined) {
        await authorizeReplay?.(manager, receipt);
        return receipt;
      }
      const response = await mutate(manager, (patientId, revoked) => changes.set(patientId, revoked ?? changes.get(patientId)));
      await manager.insert(MutationReceiptEntity, {
        key: input.idempotencyKey, request: JSON.stringify([route, input]), response: JSON.stringify(response),
      });
      return response;
    });
    for (const [patientId, revoked] of changes) myDayChanges(database).next({ patientId, ...(revoked && { revoked }) });
    return result;
  });
}
