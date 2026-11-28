import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ScheduleOverrides1795564800015 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE schedule_proposal ADD COLUMN overrides TEXT');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE schedule_proposal DROP COLUMN overrides');
  }
}
