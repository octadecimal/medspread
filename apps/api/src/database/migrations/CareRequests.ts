import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CareRequests1795564800010 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`CREATE TABLE staff_member (
      id TEXT PRIMARY KEY NOT NULL,
      username TEXT NOT NULL CHECK (username <> 'admin'),
      name TEXT NOT NULL,
      job_title TEXT NOT NULL
    )`);
    await db.query('CREATE UNIQUE INDEX staff_member_username ON staff_member(username)');
    await db.query(`CREATE TABLE care_request (
      id TEXT PRIMARY KEY NOT NULL,
      patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
      recipient_id TEXT NOT NULL REFERENCES staff_member(id) ON DELETE RESTRICT,
      message TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('sent', 'in-progress', 'completed')),
      created_at TEXT NOT NULL
    )`);
    await db.query('CREATE INDEX care_request_patient ON care_request(patient_id, created_at, id)');
    await db.query('CREATE INDEX care_request_recipient ON care_request(recipient_id, created_at, id)');
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`DELETE FROM mutation_receipt WHERE json_extract(request, '$[0]') IN ('staff:create', 'debug:seed-staff')
      OR json_extract(request, '$[0]') GLOB 'care-request:send:*'`);
    await db.query('DROP TABLE care_request');
    await db.query('DROP TABLE staff_member');
  }
}
