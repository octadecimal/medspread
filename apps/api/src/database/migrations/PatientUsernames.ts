import type { MigrationInterface, QueryRunner } from 'typeorm';
import { allocatePatientUsername } from '../../patients/patient-username';

const patientReceipts = `
  json_extract(request, '$[0]') = 'patient:create'
  OR json_extract(request, '$[0]') GLOB 'patient:update:*'
  OR json_extract(request, '$[0]') GLOB 'patient:archive:*'
`;

export class PatientUsernames1795564800009 implements MigrationInterface {
  async up(db: QueryRunner): Promise<void> {
    await db.query("ALTER TABLE patient ADD COLUMN username TEXT NOT NULL DEFAULT '' CHECK (username <> 'admin')");
    const patients: { id: string; name: string }[] = await db.query('SELECT id, name FROM patient ORDER BY rowid');
    const used = new Set<string>();
    for (const { id, name } of patients) {
      const username = allocatePatientUsername(name, used);
      await db.query('UPDATE patient SET username = ? WHERE id = ?', [username, id]);
      used.add(username);
    }
    await db.query('CREATE UNIQUE INDEX patient_username ON patient(username)');
    await db.query(`UPDATE mutation_receipt SET response = json_set(response, '$.username',
      (SELECT username FROM patient WHERE id = json_extract(mutation_receipt.response, '$.id')))
      WHERE ${patientReceipts}`);
  }

  async down(db: QueryRunner): Promise<void> {
    await db.query(`UPDATE mutation_receipt SET response = json_remove(response, '$.username') WHERE ${patientReceipts}`);
    await db.query('DROP INDEX patient_username');
    await db.query('ALTER TABLE patient DROP COLUMN username');
  }
}
