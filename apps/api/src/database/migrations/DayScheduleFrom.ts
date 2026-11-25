import type { MigrationInterface, QueryRunner } from 'typeorm';

export class DayScheduleFrom1795564800006 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE day_plan ADD COLUMN schedule_from TEXT');
    await db.query('ALTER TABLE schedule_proposal ADD COLUMN schedule_from TEXT');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE schedule_proposal DROP COLUMN schedule_from');
    await db.query('ALTER TABLE day_plan DROP COLUMN schedule_from');
  }
}
