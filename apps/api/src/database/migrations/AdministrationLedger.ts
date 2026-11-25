import type { MigrationInterface, QueryRunner } from 'typeorm';

export class AdministrationLedger1795564800003 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query("ALTER TABLE day_plan ADD COLUMN schedule_status TEXT NOT NULL DEFAULT 'draft'");
    await db.query(`
      UPDATE day_plan SET schedule_status = CASE WHEN version = (
        SELECT MAX(json_extract(response, '$.version')) FROM mutation_receipt
        WHERE json_extract(request, '$[0]') = 'schedule:apply:' || day_plan.id
      ) THEN 'approved' ELSE 'needs-review' END
      WHERE EXISTS (
        SELECT 1 FROM mutation_receipt WHERE json_extract(request, '$[0]') = 'schedule:apply:' || day_plan.id
      )
    `);
    await createAdministrationTables(db, true);
    await installAdministrationGuards(db);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query('DROP TABLE administration_discrepancy');
    await db.query('DROP TABLE administration_event');
    await db.query('ALTER TABLE day_plan DROP COLUMN schedule_status');
  }
}

export async function createAdministrationTables(db: QueryRunner, requiredDetails: boolean) {
  await db.query(`
    CREATE TABLE administration_event (
      id TEXT PRIMARY KEY NOT NULL,
      obligation_id TEXT NOT NULL REFERENCES dose_obligation(id) ON DELETE RESTRICT,
      sequence INTEGER NOT NULL CHECK (sequence > 0),
      kind TEXT NOT NULL CHECK (kind IN ('recorded', 'correction')),
      status TEXT NOT NULL CHECK (status IN ('pending', 'delayed', 'given', 'missed', 'refused')),
      occurred_at TEXT,
      receiving_date TEXT,
      planned_at TEXT,
      recorded_at TEXT NOT NULL,
      staff_display_name TEXT NOT NULL ${requiredDetails ? 'CHECK (length(trim(staff_display_name)) > 0)' : ''},
      reason TEXT,
      supersedes_event_id TEXT UNIQUE REFERENCES administration_event(id) ON DELETE RESTRICT,
      UNIQUE (obligation_id, sequence),
      CHECK ((status = 'given' AND occurred_at IS NOT NULL AND receiving_date IS NOT NULL)
        OR (status != 'given' AND occurred_at IS NULL AND receiving_date IS NULL)),
      ${requiredDetails ? "CHECK ((kind = 'recorded' AND status = 'given') OR (reason IS NOT NULL AND length(trim(reason)) > 0))," : ''}
      CHECK (kind != 'correction' OR supersedes_event_id IS NOT NULL),
      CHECK (kind != 'recorded' OR status != 'pending'),
      CHECK ((sequence = 1) = (supersedes_event_id IS NULL))
    )
  `);
  await db.query(`
    CREATE TABLE administration_discrepancy (
      event_id TEXT NOT NULL REFERENCES administration_event(id) ON DELETE RESTRICT,
      rule_id TEXT NOT NULL,
      PRIMARY KEY (event_id, rule_id)
    )
  `);
}

export async function installAdministrationGuards(db: QueryRunner) {
  await db.query('CREATE INDEX administration_receiving_date ON administration_event (receiving_date)');
  await db.query(`
    CREATE TRIGGER administration_event_predecessor BEFORE INSERT ON administration_event
    WHEN NEW.sequence > 1 AND NOT EXISTS (
      SELECT 1 FROM administration_event
      WHERE id = NEW.supersedes_event_id AND obligation_id = NEW.obligation_id AND sequence = NEW.sequence - 1
    )
    BEGIN SELECT RAISE(ABORT, 'Invalid administration predecessor'); END
  `);
  for (const table of ['administration_event', 'administration_discrepancy']) {
    for (const change of ['UPDATE', 'DELETE']) {
      await db.query(`
        CREATE TRIGGER ${table}_no_${change.toLowerCase()} BEFORE ${change} ON ${table}
        BEGIN SELECT RAISE(ABORT, 'Administration history is append-only'); END
      `);
    }
  }
}
