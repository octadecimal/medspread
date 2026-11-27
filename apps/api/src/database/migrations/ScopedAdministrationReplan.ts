import type { MigrationInterface, QueryRunner } from 'typeorm';

export class ScopedAdministrationReplan1795564800007 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE schedule_proposal ADD COLUMN administration_event_id TEXT');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE schedule_proposal DROP COLUMN administration_event_id');
  }
}
