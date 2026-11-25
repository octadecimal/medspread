import type { MigrationInterface, QueryRunner } from 'typeorm';

async function rebuildMedication(db: QueryRunner, minimum: 0 | 1) {
  await db.query('PRAGMA defer_foreign_keys = ON');
  await db.query(`
    CREATE TABLE new_medication (
      id TEXT PRIMARY KEY NOT NULL,
      name TEXT NOT NULL,
      strength_form TEXT NOT NULL,
      dose_instructions TEXT NOT NULL,
      required_count INTEGER NOT NULL CHECK (required_count >= ${minimum}),
      daily_maximum INTEGER NOT NULL CHECK (daily_maximum > 0 AND daily_maximum >= required_count),
      min_interval_minutes INTEGER CHECK (min_interval_minutes >= 0),
      max_interval_minutes INTEGER CHECK (
        max_interval_minutes >= 0 AND
        (min_interval_minutes IS NULL OR max_interval_minutes >= min_interval_minutes)
      ),
      archived_at TEXT
    )
  `);
  await db.query('INSERT INTO new_medication SELECT * FROM medication');
  // Keep the original name in foreign keys from catalog rules and patient history.
  await db.query('DROP TABLE medication');
  await db.query('ALTER TABLE new_medication RENAME TO medication');
  const violations: unknown[] = await db.query('PRAGMA foreign_key_check');
  if (violations.length) throw new Error('Foreign key violation after rebuilding the medication catalog.');
  // SQLite retains the transient DROP violations even after the original parent name is restored.
  await db.query('PRAGMA defer_foreign_keys = OFF');
}

export class ZeroRequiredMedicationCount1795564800005 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await rebuildMedication(db, 0);
  }

  async down(db: QueryRunner): Promise<void> {
    // The original check rejects zero rows and rolls back without changing the catalog.
    await rebuildMedication(db, 1);
  }
}
