import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MedicationWindowTiming1795564800008 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query("ALTER TABLE medication ADD COLUMN window_timing_preference TEXT NOT NULL DEFAULT 'any'"
      + " CHECK (window_timing_preference IN ('any', 'prefer-start'))");
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE medication DROP COLUMN window_timing_preference');
  }
}
