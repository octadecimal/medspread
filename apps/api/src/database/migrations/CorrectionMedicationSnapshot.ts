import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CorrectionMedicationSnapshot1795564800013 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE administration_event ADD COLUMN correction_medication_name TEXT');
    await db.query('ALTER TABLE administration_event ADD COLUMN correction_strength_form TEXT');
  }

  async down(db: QueryRunner): Promise<void> {
    const snapshots = await db.query(`SELECT 1 FROM administration_event
      WHERE correction_medication_name IS NOT NULL OR correction_strength_form IS NOT NULL LIMIT 1`);
    if (snapshots.length) throw new Error('Correction medication snapshots cannot be represented by the previous schema.');
    await db.query('ALTER TABLE administration_event DROP COLUMN correction_strength_form');
    await db.query('ALTER TABLE administration_event DROP COLUMN correction_medication_name');
  }
}
