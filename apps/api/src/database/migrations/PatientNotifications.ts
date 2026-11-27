import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PatientNotifications1795564800010 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`CREATE TABLE notification_preference (
      patient_id TEXT PRIMARY KEY NOT NULL REFERENCES patient(id) ON DELETE CASCADE,
      upcoming BOOLEAN NOT NULL, closing BOOLEAN NOT NULL
    )`);
    await db.query(`CREATE TABLE notification_device (
      token TEXT PRIMARY KEY NOT NULL, patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE CASCADE,
      session_key TEXT NOT NULL
    )`);
    await db.query('CREATE INDEX notification_device_patient ON notification_device(patient_id)');
    await db.query('CREATE UNIQUE INDEX notification_device_session ON notification_device(session_key)');
    await db.query(`CREATE TABLE notification_delivery (
      patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE CASCADE,
      occurrence_id TEXT NOT NULL, device_key TEXT NOT NULL, expires_at INTEGER NOT NULL,
      PRIMARY KEY (patient_id, occurrence_id, device_key)
    )`);
    await db.query('CREATE INDEX notification_delivery_expiry ON notification_delivery(expires_at)');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE notification_delivery');
    await db.query('DROP TABLE notification_device');
    await db.query('DROP TABLE notification_preference');
  }
}
