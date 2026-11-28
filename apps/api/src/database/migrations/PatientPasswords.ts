import type { MigrationInterface, QueryRunner } from 'typeorm';

export class PatientPasswords1795564800017 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE patient ADD COLUMN password_hash TEXT');
  }

  async down(queryRunner: QueryRunner) {
    const rows = await queryRunner.query('SELECT 1 FROM patient WHERE password_hash IS NOT NULL LIMIT 1');
    if (rows.length) throw new Error('Patient passwords cannot be represented by the previous schema.');
    await queryRunner.query('ALTER TABLE patient DROP COLUMN password_hash');
  }
}
