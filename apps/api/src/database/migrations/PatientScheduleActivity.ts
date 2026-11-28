import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PatientScheduleActivity1795564800016 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE patient_schedule_activity (
        id TEXT PRIMARY KEY NOT NULL,
        patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        day_id TEXT NOT NULL REFERENCES day_plan(id) ON DELETE RESTRICT,
        action TEXT NOT NULL,
        obligation_id TEXT,
        recorded_at TEXT NOT NULL
      )
    `);
    await db.query('CREATE INDEX patient_schedule_activity_recorded ON patient_schedule_activity(patient_id, recorded_at, id)');
  }

  async down(db: QueryRunner): Promise<void> {
    const rows = await db.query('SELECT 1 FROM patient_schedule_activity LIMIT 1');
    if (rows.length) throw new Error('Schedule activity cannot be represented by the previous schema.');
    await db.query('DROP TABLE patient_schedule_activity');
  }
}
