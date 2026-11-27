import type { MigrationInterface, QueryRunner } from 'typeorm';

export class SplitReminderPreferences1795564800011 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE notification_preference RENAME COLUMN upcoming TO scheduled_doses');
    await db.query('ALTER TABLE notification_preference ADD COLUMN upcoming_groups BOOLEAN NOT NULL DEFAULT 0');
    await db.query('UPDATE notification_preference SET upcoming_groups = scheduled_doses');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('UPDATE notification_preference SET scheduled_doses = scheduled_doses OR upcoming_groups');
    await db.query('ALTER TABLE notification_preference DROP COLUMN upcoming_groups');
    await db.query('ALTER TABLE notification_preference RENAME COLUMN scheduled_doses TO upcoming');
  }
}
