import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { DataSource } from 'typeorm';
import { databaseOptions } from '../src/database/data-source';
import { onConnection } from '../src/database/connection-queue';
import { CareRequests1795564800010 } from '../src/database/migrations/CareRequests';
import { RequestsService } from '../src/requests/requests.service';
import { rollBackTo } from './roll-back-to';

it('honors a queued patient archive and removes feature receipts during rollback', async () => {
  const db = await new DataSource(databaseOptions(':memory:')).initialize();
  try {
    const service = new RequestsService(db);
    const patient = randomUUID();
    await db.query('INSERT INTO patient (id, name, username, version) VALUES (?, ?, ?, 1)', [patient, 'Example', 'example']);
    const provision = { name: 'Maya Example', jobTitle: 'Therapist', idempotencyKey: randomUUID() };
    const staff = await service.addStaff(provision);
    const payload = { recipientId: staff.id, message: 'Hello', idempotencyKey: randomUUID() };
    await service.send(patient, payload);
    const archive = onConnection(db, () => db.query('UPDATE patient SET archived_at = ? WHERE id = ?', [new Date().toISOString(), patient]));
    const results = await Promise.allSettled([service.list('patient_id', patient), service.send(patient, payload)]);
    await archive;
    expect(results.map(result => result.status)).toEqual(['rejected', 'rejected']);
    expect(await service.list('recipient_id', staff.id)).toHaveLength(1);
    await rollBackTo(db, CareRequests1795564800010.name);
    await db.undoLastMigration();
    expect(await db.query('SELECT key FROM mutation_receipt')).toEqual([]);
    await db.runMigrations();
    const replacement = await service.addStaff(provision);
    expect(replacement.id).not.toBe(staff.id);
    expect(await service.directory()).toEqual([replacement]);
  } finally {
    await db.destroy();
  }
});
