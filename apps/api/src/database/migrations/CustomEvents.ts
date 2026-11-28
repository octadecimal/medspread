import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CustomEvents1795564800018 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query(`
      CREATE TABLE scheduled_event (
        id TEXT PRIMARY KEY NOT NULL REFERENCES meeting(id) ON DELETE RESTRICT,
        version INTEGER NOT NULL
      )
    `);
    await db.query(`
      CREATE TABLE scheduled_event_revision (
        event_id TEXT NOT NULL REFERENCES scheduled_event(id) ON DELETE RESTRICT,
        version INTEGER NOT NULL,
        effective_date TEXT NOT NULL,
        definition TEXT,
        PRIMARY KEY (event_id, version)
      )
    `);
    await db.query('CREATE INDEX scheduled_event_revision_date ON scheduled_event_revision(effective_date)');
    await db.query(`
      CREATE TABLE scheduled_event_exception (
        event_id TEXT NOT NULL REFERENCES scheduled_event(id) ON DELETE RESTRICT,
        date TEXT NOT NULL,
        version INTEGER NOT NULL,
        occurrence TEXT,
        PRIMARY KEY (event_id, date)
      )
    `);
    await db.query('CREATE INDEX scheduled_event_exception_date ON scheduled_event_exception(date)');
  }

  async down(db: QueryRunner): Promise<void> {
    const rows = await db.query('SELECT 1 FROM scheduled_event LIMIT 1');
    if (rows.length) throw new Error('Custom events cannot be represented by the previous schema.');
    await db.query('DROP TABLE scheduled_event_exception');
    await db.query('DROP TABLE scheduled_event_revision');
    await db.query('DROP TABLE scheduled_event');
  }
}
