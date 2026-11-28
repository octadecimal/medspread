import type { MigrationInterface, QueryRunner } from 'typeorm';

export class GroupAttendance1795564800014 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`CREATE TABLE group_attendance (
      assignment_id TEXT NOT NULL REFERENCES day_meeting(id) ON DELETE RESTRICT,
      session_id TEXT NOT NULL,
      date TEXT NOT NULL,
      timezone TEXT NOT NULL,
      start_time TEXT NOT NULL,
      duration_minutes INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('attended', 'missed', 'declined')),
      version INTEGER NOT NULL CHECK (version > 0),
      PRIMARY KEY (assignment_id, session_id)
    )`);
    await db.query('CREATE INDEX group_attendance_date ON group_attendance(date)');
  }

  async down(db: QueryRunner): Promise<void> {
    const rows = await db.query('SELECT 1 FROM group_attendance LIMIT 1');
    if (rows.length) throw new Error('Group attendance records cannot be represented by the previous schema.');
    await db.query('DROP TABLE group_attendance');
  }
}
