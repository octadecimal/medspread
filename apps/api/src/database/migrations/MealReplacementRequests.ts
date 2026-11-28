import type { MigrationInterface, QueryRunner } from 'typeorm';

async function replaceRequests(db: QueryRunner, mealReplacements: boolean) {
  const columns = 'id, patient_id, recipient_id, message, status, created_at';
  await db.query(`CREATE TABLE care_request_replacement (
    id TEXT PRIMARY KEY NOT NULL,
    patient_id TEXT NOT NULL REFERENCES patient(id) ON DELETE RESTRICT,
    recipient_id TEXT ${mealReplacements ? '' : 'NOT NULL'} REFERENCES staff_member(id) ON DELETE RESTRICT,
    message TEXT ${mealReplacements ? '' : 'NOT NULL'},
    status TEXT NOT NULL CHECK (status IN ('sent', 'in-progress', 'completed')),
    created_at TEXT NOT NULL${mealReplacements ? `,
    meal_date TEXT,
    meal TEXT CHECK (meal IN ('Hamburger', 'Chicken & Rice', 'Grilled Cheese')),
    notes TEXT,
    CHECK (
      (recipient_id IS NOT NULL AND message IS NOT NULL AND meal_date IS NULL AND meal IS NULL AND notes IS NULL)
      OR (recipient_id IS NULL AND message IS NULL AND meal_date IS NOT NULL AND meal IS NOT NULL AND notes IS NOT NULL)
    )` : ''}
  )`);
  await db.query(`INSERT INTO care_request_replacement (${columns}) SELECT ${columns} FROM care_request`);
  await db.query('DROP TABLE care_request');
  await db.query('ALTER TABLE care_request_replacement RENAME TO care_request');
  await db.query('CREATE INDEX care_request_patient ON care_request(patient_id, created_at, id)');
  await db.query('CREATE INDEX care_request_recipient ON care_request(recipient_id, created_at, id)');
}

export class MealReplacementRequests1795564800012 implements MigrationInterface {
  up(db: QueryRunner): Promise<void> {
    return replaceRequests(db, true);
  }

  async down(db: QueryRunner): Promise<void> {
    const meals = await db.query('SELECT 1 FROM care_request WHERE recipient_id IS NULL LIMIT 1');
    if (meals.length) throw new Error('Meal replacement requests cannot be represented by the previous schema.');
    await replaceRequests(db, false);
  }
}
