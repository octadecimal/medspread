import { randomUUID } from 'node:crypto';
import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { FieldError, Medication, MedicationInput } from '@medspread/contracts';
import { DataSource, EntityManager, In, IsNull } from 'typeorm';
import { onConnection } from '../database/connection-queue';
import { badFields, checkUnchanged } from '../validation';
import {
  MedicationEntity, MedicationFixedTimeEntity, MedicationSeparationEntity, MedicationWindowEntity,
} from './catalog.entities';

@Injectable()
export class MedicationsService {
  constructor(@Inject(DataSource) private readonly database: DataSource) {}

  async list(): Promise<Medication[]> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const rows = await manager.find(MedicationEntity, { order: { name: 'ASC', id: 'ASC' } });
      return this.withRules(manager, rows);
    });
  }

  get(id: string): Promise<Medication> {
    return onConnection(this.database, () => this.read(this.database.manager, id));
  }

  async read(manager: EntityManager, id: string): Promise<Medication> {
    const row = await this.findRow(manager, id);
    const [medication] = await this.withRules(manager, [row]);
    return medication!;
  }

  create(input: MedicationInput) {
    return onConnection(this.database, () => this.database.transaction((manager) => this.createInTransaction(manager, input)));
  }

  createInTransaction(manager: EntityManager, input: MedicationInput) {
    return this.write(manager, randomUUID(), input, true);
  }

  update(id: string, input: MedicationInput, expected?: MedicationInput) {
    return onConnection(this.database, () => this.database.transaction((manager) => this.write(manager, id, input, false, expected)));
  }

  async archive(id: string): Promise<void> {
    return onConnection(this.database, async () => {
      const manager = this.database.manager;
      const { affected } = await manager.update(
        MedicationEntity, { id, archivedAt: IsNull() }, { archivedAt: new Date().toISOString() },
      );
      if (!affected) await this.findRow(manager, id);
    });
  }

  private async findRow(manager: EntityManager, id: string) {
    const row = await manager.findOneBy(MedicationEntity, { id });
    if (!row) throw new NotFoundException('Medication not found.');
    return row;
  }

  private async withRules(manager: EntityManager, rows: MedicationEntity[]): Promise<Medication[]> {
    const medicationId = In(rows.map(({ id }) => id));
    if (rows.length === 0) return [];
    const options = { where: { medicationId }, order: { position: 'ASC' as const } };
    const windows = await manager.find(MedicationWindowEntity, options);
    const fixed = await manager.find(MedicationFixedTimeEntity, options);
    const separations = await manager.find(MedicationSeparationEntity, options);
    const windowsById = Map.groupBy(windows, (window) => window.medicationId);
    const fixedById = Map.groupBy(fixed, (time) => time.medicationId);
    const separationsById = Map.groupBy(separations, (pair) => pair.medicationId);

    return rows.map((row) => ({
      ...row,
      allowedWindows: (windowsById.get(row.id) ?? []).map(({ start, end }) => ({ start, end })),
      fixedTimes: (fixedById.get(row.id) ?? []).map(({ time }) => time),
      separations: (separationsById.get(row.id) ?? []).map(({ otherMedicationId, minimumMinutes }) => ({
        medicationId: otherMedicationId, minimumMinutes,
      })),
    }));
  }

  private async write(manager: EntityManager, id: string, input: MedicationInput, creating: boolean, expected?: MedicationInput): Promise<Medication> {
    if (!creating) {
      const existing = await this.findRow(manager, id);
      if (existing.archivedAt) throw new ConflictException('Archived medications cannot be edited.');
      if (expected) {
        const [current] = await this.withRules(manager, [existing]);
        checkUnchanged(current, { ...expected, windowTimingPreference: expected.windowTimingPreference ?? 'any', id, archivedAt: null });
      }
    }
    const { allowedWindows, fixedTimes, separations, windowTimingPreference = 'any', ...details } = input;
    const fields = { ...details, windowTimingPreference };
    const previous = await manager.findBy(MedicationSeparationEntity, { medicationId: id });
    await checkSeparationTargets(manager, id, separations, previous.map(({ otherMedicationId, minimumMinutes }) => ({
      medicationId: otherMedicationId, minimumMinutes,
    })));

    if (creating) {
      await manager.insert(MedicationEntity, { id, ...fields });
    } else {
      await manager.update(MedicationEntity, { id }, fields);
      await manager.delete(MedicationWindowEntity, { medicationId: id });
      await manager.delete(MedicationFixedTimeEntity, { medicationId: id });
      await manager.delete(MedicationSeparationEntity, { medicationId: id });
    }

    if (allowedWindows.length) {
      await manager.insert(MedicationWindowEntity,
        allowedWindows.map((window, position) => ({ medicationId: id, position, ...window })));
    }
    if (fixedTimes.length) {
      await manager.insert(MedicationFixedTimeEntity,
        fixedTimes.map((time, position) => ({ medicationId: id, position, time })));
    }
    if (separations.length) {
      await manager.insert(MedicationSeparationEntity, separations.map(({ medicationId, minimumMinutes }, position) => ({
        medicationId: id, otherMedicationId: medicationId, position, minimumMinutes,
      })));
    }
    return { id, ...input, windowTimingPreference, archivedAt: null };
  }
}

export async function checkSeparationTargets(
  manager: EntityManager, id: string, separations: MedicationInput['separations'],
  existing: MedicationInput['separations'], prefix = '',
) {
  if (separations.length === 0) return;
  const targets = await manager.findBy(MedicationEntity, { id: In(separations.map((pair) => pair.medicationId)) });
  const byId = new Map(targets.map((target) => [target.id, target]));
  const existingMinutes = new Map(existing.map((pair) => [pair.medicationId, pair.minimumMinutes]));

  const errors: FieldError[] = [];
  separations.forEach(({ medicationId, minimumMinutes }, index) => {
    const target = byId.get(medicationId);
    const field = prefix + 'separations.' + index + '.medicationId';
    if (medicationId === id) {
      errors.push({ field, message: 'A medication cannot have a pair rule with itself.' });
    } else if (!target) {
      errors.push({ field, message: 'Medication does not exist.' });
    } else if (target.archivedAt && existingMinutes.get(medicationId) !== minimumMinutes) {
      errors.push({ field, message: 'Choose an active medication for a new or changed rule.' });
    }
  });
  if (errors.length) badFields(errors);
}
