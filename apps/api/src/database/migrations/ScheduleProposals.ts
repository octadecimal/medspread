import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ScheduleProposals1795564800002 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query("ALTER TABLE day_plan ADD COLUMN schedule_carry_forward TEXT NOT NULL DEFAULT '[]'");
    await db.query(`
      CREATE TABLE schedule_proposal (
        id TEXT PRIMARY KEY NOT NULL,
        day_id TEXT NOT NULL REFERENCES day_plan(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        context_fingerprint TEXT NOT NULL,
        solver_ms REAL NOT NULL,
        result TEXT NOT NULL
      )
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE schedule_proposal');
    await db.query('ALTER TABLE day_plan DROP COLUMN schedule_carry_forward');
  }
}
