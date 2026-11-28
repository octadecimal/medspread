import type { MigrationInterface, QueryRunner } from 'typeorm';

async function replaceRequests(db: QueryRunner, visitors: boolean) {
  const columns = 'id, patient_id, recipient_id, message, status, created_at, meal_date, meal, notes';
  const noVisitor = visitors ? ' AND visitor_name IS NULL AND relation IS NULL AND over_18 IS NULL' : '';
  const existingStatus = visitors ? " AND status IN ('sent', 'in-progress', 'completed')" : '';
  await db.query(`CREATE TABLE care_request_replacement (
    id TEXT PRIMARY KEY NOT NULL,
    patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
    recipient_id TEXT REFERENCES staff_member(id) ON DELETE RESTRICT,
    message TEXT,
    status TEXT NOT NULL CHECK (status IN ('sent', 'in-progress', 'completed'${visitors ? ", 'approved'" : ''})),
    created_at TEXT NOT NULL,
    meal_date TEXT,
    meal TEXT CHECK (meal IN ('Hamburger', 'Chicken & Rice', 'Grilled Cheese')),
    notes TEXT,${visitors ? `
    visitor_name TEXT,
    relation TEXT,
    over_18 INTEGER,` : ''}
    CHECK (
      (recipient_id IS NOT NULL AND message IS NOT NULL AND meal_date IS NULL AND meal IS NULL AND notes IS NULL${noVisitor}${existingStatus})
      OR (recipient_id IS NULL AND message IS NULL AND meal_date IS NOT NULL AND meal IS NOT NULL AND notes IS NOT NULL${noVisitor}${existingStatus})${visitors ? `
      OR (recipient_id IS NULL AND message IS NULL AND meal_date IS NULL AND meal IS NULL AND notes IS NULL
        AND visitor_name IS NOT NULL AND length(trim(visitor_name)) BETWEEN 1 AND 120
        AND relation IS NOT NULL AND length(trim(relation)) BETWEEN 1 AND 120
        AND over_18 IS NOT NULL AND over_18 IN (0, 1) AND status IN ('sent', 'approved'))` : ''}
    )
  )`);
  await db.query(`INSERT INTO care_request_replacement (${columns}) SELECT ${columns} FROM care_request`);
  await db.query('DROP TABLE care_request');
  await db.query('ALTER TABLE care_request_replacement RENAME TO care_request');
  await db.query('CREATE INDEX care_request_patient ON care_request(patient_id, created_at, id)');
  await db.query('CREATE INDEX care_request_recipient ON care_request(recipient_id, created_at, id)');
}

export class VisitorRequests1795564800019 implements MigrationInterface {
  up(db: QueryRunner): Promise<void> {
    return replaceRequests(db, true);
  }

  async down(db: QueryRunner): Promise<void> {
    const visitors = await db.query('SELECT 1 FROM care_request WHERE visitor_name IS NOT NULL LIMIT 1');
    if (visitors.length) throw new Error('Visitor requests cannot be represented by the previous schema.');
    await replaceRequests(db, false);
  }
}
