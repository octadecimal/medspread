import type { MigrationInterface, QueryRunner } from 'typeorm';

export class StaffPasswords1795564800022 implements MigrationInterface {
  async up(queryRunner: QueryRunner) {
    await queryRunner.query('ALTER TABLE staff_member ADD COLUMN password_hash TEXT');
  }

  async down(queryRunner: QueryRunner) {
    const rows = await queryRunner.query('SELECT 1 FROM staff_member WHERE password_hash IS NOT NULL LIMIT 1');
    if (rows.length) throw new Error('Staff passwords cannot be represented by the previous schema.');
    await queryRunner.query('ALTER TABLE staff_member DROP COLUMN password_hash');
  }
}
