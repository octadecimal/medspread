import type { MigrationInterface, QueryRunner } from 'typeorm';

export class MeetingWeekdays1795564800017 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE meeting ADD COLUMN weekdays TEXT');
  }

  async down(db: QueryRunner): Promise<void> {
    const rows = await db.query(`
      SELECT 1 FROM meeting WHERE weekdays IS NOT NULL
      UNION ALL
      SELECT 1 FROM patient_meeting_revision WHERE
        CASE WHEN json_valid(rules) THEN json_type(rules, '$.weekdays') END IS NOT NULL
      UNION ALL
      SELECT 1 FROM day_meeting WHERE
        CASE WHEN json_valid(rules) THEN json_type(rules, '$.weekdays') END IS NOT NULL
      LIMIT 1
    `);
    if (rows.length) throw new Error('Event weekdays cannot be represented by the previous schema.');
    await db.query('ALTER TABLE meeting DROP COLUMN weekdays');
  }
}
