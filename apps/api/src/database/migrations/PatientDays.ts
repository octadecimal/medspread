import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PatientDays1795564800001 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE patient (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        medication_window TEXT,
        archived_at TEXT,
        version INTEGER NOT NULL CHECK (version > 0)
      )
    `);
    await db.query(`
      CREATE TABLE patient_regimen_revision (
        patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        version INTEGER NOT NULL,
        effective_date TEXT NOT NULL,
        medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        rules TEXT,
        regimen_start_at TEXT,
        PRIMARY KEY (patient_id, version)
      )
    `);
    await db.query(`
      CREATE TABLE patient_meeting_revision (
        patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        version INTEGER NOT NULL,
        effective_date TEXT NOT NULL,
        meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE RESTRICT,
        rules TEXT,
        PRIMARY KEY (patient_id, version)
      )
    `);
    await db.query(`
      CREATE TABLE patient_window_revision (
        patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        version INTEGER NOT NULL,
        effective_date TEXT NOT NULL,
        medication_window TEXT NOT NULL,
        PRIMARY KEY (patient_id, version)
      )
    `);
    for (const kind of ['regimen', 'meeting', 'window']) {
      await db.query(`CREATE INDEX patient_${kind}_effective ON patient_${kind}_revision(patient_id, effective_date, version)`);
    }
    await db.query(`
      CREATE TABLE day_plan (
        id TEXT PRIMARY KEY NOT NULL,
        patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
        date TEXT NOT NULL,
        timezone TEXT NOT NULL,
        version INTEGER NOT NULL CHECK (version > 0),
        medication_window TEXT NOT NULL,
        window_source TEXT NOT NULL CHECK (window_source IN ('patient', 'day', 'clinic')),
        UNIQUE (patient_id, date)
      )
    `);
    await db.query(`
      CREATE TABLE day_medication (
        id TEXT PRIMARY KEY NOT NULL,
        day_id TEXT NOT NULL REFERENCES day_plan(id) ON DELETE RESTRICT,
        medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        rules TEXT,
        regimen_start_at TEXT,
        overridden BOOLEAN NOT NULL,
        UNIQUE (day_id, medication_id)
      )
    `);
    await db.query(`
      CREATE TABLE day_meeting (
        id TEXT PRIMARY KEY NOT NULL,
        day_id TEXT NOT NULL REFERENCES day_plan(id) ON DELETE RESTRICT,
        meeting_id TEXT NOT NULL REFERENCES meeting(id) ON DELETE RESTRICT,
        rules TEXT,
        overridden BOOLEAN NOT NULL,
        UNIQUE (day_id, meeting_id)
      )
    `);
    await db.query(`
      CREATE TABLE dose_obligation (
        id TEXT PRIMARY KEY NOT NULL,
        day_medication_id TEXT NOT NULL REFERENCES day_medication(id) ON DELETE RESTRICT,
        ordinal INTEGER NOT NULL CHECK (ordinal > 0),
        medication TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('pending', 'delayed', 'given', 'missed', 'refused', 'cancelled')),
        original_scheduled_at TEXT,
        current_planned_at TEXT,
        pinned_at TEXT,
        cancellation_reason TEXT,
        UNIQUE (day_medication_id, ordinal)
      )
    `);
    await db.query(`
      CREATE TABLE mutation_receipt (
        key TEXT PRIMARY KEY NOT NULL,
        request TEXT NOT NULL,
        response TEXT NOT NULL
      )
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    for (const table of [
      'mutation_receipt', 'dose_obligation', 'day_meeting', 'day_medication', 'day_plan',
      'patient_window_revision', 'patient_meeting_revision', 'patient_regimen_revision', 'patient',
    ]) {
      await db.query(`DROP TABLE ${table}`);
    }
  }
}
