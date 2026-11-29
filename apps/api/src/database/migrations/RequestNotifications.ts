import type { MigrationInterface, QueryRunner } from 'typeorm';

export class RequestNotifications1795564800023 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query('ALTER TABLE notification_device RENAME TO previous_notification_device');
    await db.query(`CREATE TABLE notification_device (
      token TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT REFERENCES patient(id) ON DELETE CASCADE,
      staff_id TEXT REFERENCES staff_member(id) ON DELETE CASCADE,
      session_key TEXT NOT NULL,
      CHECK ((patient_id IS NULL) <> (staff_id IS NULL))
    )`);
    await db.query(`INSERT INTO notification_device (token, patient_id, session_key)
      SELECT token, patient_id, session_key FROM previous_notification_device`);
    await db.query('DROP TABLE previous_notification_device');
    await this.indexDevices(db);
    await db.query('CREATE INDEX notification_device_staff ON notification_device(staff_id)');
    await db.query(`CREATE TABLE request_notification (
      request_id TEXT NOT NULL REFERENCES care_request(id) ON DELETE CASCADE,
      status TEXT NOT NULL,
      expires_at INTEGER NOT NULL,
      PRIMARY KEY (request_id, status)
    )`);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE request_notification');
    await db.query('ALTER TABLE notification_device RENAME TO previous_notification_device');
    await db.query(`CREATE TABLE notification_device (
      token TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE CASCADE,
      session_key TEXT NOT NULL
    )`);
    await db.query(`INSERT INTO notification_device (token, patient_id, session_key)
      SELECT token, patient_id, session_key FROM previous_notification_device WHERE patient_id IS NOT NULL`);
    await db.query('DROP TABLE previous_notification_device');
    await this.indexDevices(db);
  }

  private async indexDevices(db: QueryRunner): Promise<void> {
    await db.query('CREATE INDEX notification_device_patient ON notification_device(patient_id)');
    await db.query('CREATE UNIQUE INDEX notification_device_session ON notification_device(session_key)');
  }
}
