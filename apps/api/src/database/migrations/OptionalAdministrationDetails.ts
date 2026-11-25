import type { MigrationInterface, QueryRunner } from 'typeorm';
import { createAdministrationTables, installAdministrationGuards } from './AdministrationLedger';

async function rebuildLedger(db: QueryRunner, requiredDetails: boolean) {
  // Rollbacks can run with foreign keys enabled. Defer the old table's self-reference through the rebuild.
  await db.query('PRAGMA defer_foreign_keys = ON');
  await db.query('ALTER TABLE administration_discrepancy RENAME TO old_administration_discrepancy');
  await db.query('ALTER TABLE administration_event RENAME TO old_administration_event');
  await createAdministrationTables(db, requiredDetails);
  await db.query('INSERT INTO administration_event SELECT * FROM old_administration_event');
  await db.query('INSERT INTO administration_discrepancy SELECT * FROM old_administration_discrepancy');
  await db.query('DROP TABLE old_administration_discrepancy');
  await db.query('DROP TABLE old_administration_event');
  await installAdministrationGuards(db);
  for (const table of ['administration_event', 'administration_discrepancy']) {
    const violations: unknown[] = await db.query(`PRAGMA foreign_key_check(${table})`);
    if (violations.length) throw new Error(`Foreign key violation in ${table} after rebuilding the administration ledger.`);
  }
}

export class OptionalAdministrationDetails1795564800004 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await rebuildLedger(db, false);
  }

  async down(db: QueryRunner): Promise<void> {
    // Incompatible rows fail the original checks and roll back the migration without altering history.
    await rebuildLedger(db, true);
  }
}
