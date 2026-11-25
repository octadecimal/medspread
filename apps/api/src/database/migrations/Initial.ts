import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Initial1795564800000 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE clinic_settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        timezone TEXT NOT NULL,
        window_start TEXT NOT NULL,
        window_end TEXT NOT NULL CHECK (window_end >= window_start)
      )
    `);
    await db.query(`
      CREATE TABLE medication (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        strength_form TEXT NOT NULL,
        dose_instructions TEXT NOT NULL,
        required_count INTEGER NOT NULL CHECK (required_count > 0),
        daily_maximum INTEGER NOT NULL CHECK (daily_maximum >= required_count),
        min_interval_minutes INTEGER CHECK (min_interval_minutes >= 0),
        max_interval_minutes INTEGER CHECK (
          max_interval_minutes >= 0 AND
          (min_interval_minutes IS NULL OR max_interval_minutes >= min_interval_minutes)
        ),
        archived_at TEXT
      )
    `);
    await db.query(`
      CREATE TABLE medication_window (
        medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        position INTEGER NOT NULL,
        start TEXT NOT NULL,
        end TEXT NOT NULL CHECK (end >= start),
        PRIMARY KEY (medication_id, position)
      )
    `);
    await db.query(`
      CREATE TABLE medication_fixed_time (
        medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        position INTEGER NOT NULL,
        time TEXT NOT NULL,
        PRIMARY KEY (medication_id, position),
        UNIQUE (medication_id, time)
      )
    `);
    await db.query(`
      CREATE TABLE medication_separation (
        medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        other_medication_id TEXT NOT NULL REFERENCES medication(id) ON DELETE RESTRICT,
        position INTEGER NOT NULL,
        minimum_minutes INTEGER NOT NULL CHECK (minimum_minutes >= 0),
        CHECK (medication_id <> other_medication_id),
        PRIMARY KEY (medication_id, other_medication_id)
      )
    `);
    await db.query('CREATE INDEX medication_separation_target ON medication_separation(other_medication_id)');
    await db.query(`
      CREATE TABLE meeting (
        id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL CHECK (duration_minutes > 0),
        archived_at TEXT
      )
    `);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE meeting');
    await db.query('DROP TABLE medication_separation');
    await db.query('DROP TABLE medication_fixed_time');
    await db.query('DROP TABLE medication_window');
    await db.query('DROP TABLE medication');
    await db.query('DROP TABLE clinic_settings');
  }
}
