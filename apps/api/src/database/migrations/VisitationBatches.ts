import type { MigrationInterface, QueryRunner } from 'typeorm';

export class VisitationBatches1795564800020 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`CREATE TABLE visitation_request (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL
    )`);
    await db.query('CREATE INDEX visitation_request_patient ON visitation_request(patient_id, created_at, id)');
    await db.query('ALTER TABLE care_request ADD COLUMN visitation_id TEXT REFERENCES visitation_request(id) ON DELETE RESTRICT');
    await db.query(`ALTER TABLE care_request ADD COLUMN visitation_position INTEGER CHECK (
      (visitation_id IS NULL AND visitation_position IS NULL) OR
      (visitation_id IS NOT NULL AND visitation_position IS NOT NULL AND visitation_position >= 0 AND visitor_name IS NOT NULL)
    )`);
    await db.query(`INSERT INTO visitation_request (id, patient_id, created_at)
      SELECT id, patient_id, created_at FROM care_request WHERE visitor_name IS NOT NULL`);
    await db.query('UPDATE care_request SET visitation_id = id, visitation_position = 0 WHERE visitor_name IS NOT NULL');
    await db.query('CREATE UNIQUE INDEX care_request_visitation ON care_request(visitation_id, visitation_position)');
  }

  async down(db: QueryRunner): Promise<void> {
    const batches = await db.query('SELECT 1 FROM care_request WHERE visitation_id IS NOT NULL GROUP BY visitation_id HAVING COUNT(*) > 1 LIMIT 1');
    if (batches.length) throw new Error('Visitation batches cannot be represented by the previous schema.');
    await db.query('DROP INDEX care_request_visitation');
    await db.query('ALTER TABLE care_request DROP COLUMN visitation_position');
    await db.query('ALTER TABLE care_request DROP COLUMN visitation_id');
    await db.query('DROP TABLE visitation_request');
  }
}
