import type { MigrationInterface, QueryRunner } from 'typeorm';

async function replaceRequests(db: QueryRunner, allowRejection: boolean) {
  const rejection = allowRejection ? ", 'rejected'" : '';
  const columns = `id, patient_id, recipient_id, message, status, created_at, meal_date, meal, notes,
    visitor_name, relation, over_18, visitation_id, visitation_position`;
  await db.query(`CREATE TABLE care_request_replacement (
    id TEXT PRIMARY KEY NOT NULL,
    patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
    recipient_id TEXT REFERENCES staff_member(id) ON DELETE RESTRICT,
    message TEXT,
    status TEXT NOT NULL CHECK (status IN ('sent', 'in-progress', 'completed', 'approved'${rejection})),
    created_at TEXT NOT NULL,
    meal_date TEXT,
    meal TEXT CHECK (meal IN ('Hamburger', 'Chicken & Rice', 'Grilled Cheese')),
    notes TEXT,
    visitor_name TEXT,
    relation TEXT,
    over_18 INTEGER,
    visitation_id TEXT REFERENCES visitation_request(id) ON DELETE RESTRICT,
    visitation_position INTEGER CHECK (
      (visitation_id IS NULL AND visitation_position IS NULL) OR
      (visitation_id IS NOT NULL AND visitation_position IS NOT NULL AND visitation_position >= 0 AND visitor_name IS NOT NULL)
    ),
    CHECK (
      (recipient_id IS NOT NULL AND message IS NOT NULL AND meal_date IS NULL AND meal IS NULL AND notes IS NULL
        AND visitor_name IS NULL AND relation IS NULL AND over_18 IS NULL AND status IN ('sent', 'in-progress', 'completed'))
      OR (recipient_id IS NULL AND message IS NULL AND meal_date IS NOT NULL AND meal IS NOT NULL AND notes IS NOT NULL
        AND visitor_name IS NULL AND relation IS NULL AND over_18 IS NULL AND status IN ('sent', 'in-progress', 'completed'))
      OR (recipient_id IS NULL AND message IS NULL AND meal_date IS NULL AND meal IS NULL AND notes IS NULL
        AND visitor_name IS NOT NULL AND length(trim(visitor_name)) BETWEEN 1 AND 120
        AND relation IS NOT NULL AND length(trim(relation)) BETWEEN 1 AND 120
        AND over_18 IS NOT NULL AND over_18 IN (0, 1) AND status IN ('sent', 'approved'${rejection}))
    )
  )`);
  await db.query(`INSERT INTO care_request_replacement (${columns}) SELECT ${columns} FROM care_request`);
  await db.query('DROP TABLE care_request');
  await db.query('ALTER TABLE care_request_replacement RENAME TO care_request');
  await db.query('CREATE INDEX care_request_patient ON care_request(patient_id, created_at, id)');
  await db.query('CREATE INDEX care_request_recipient ON care_request(recipient_id, created_at, id)');
  await db.query('CREATE UNIQUE INDEX care_request_visitation ON care_request(visitation_id, visitation_position)');
}

export class VisitorRejections1795564800021 implements MigrationInterface {
  up(db: QueryRunner): Promise<void> {
    return replaceRequests(db, true);
  }

  async down(db: QueryRunner): Promise<void> {
    const rejected = await db.query("SELECT 1 FROM care_request WHERE status = 'rejected' LIMIT 1");
    if (rejected.length) throw new Error('Rejected visitors cannot be represented by the previous schema.');
    await replaceRequests(db, false);
  }
}
