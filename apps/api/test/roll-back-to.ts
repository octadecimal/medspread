import type { DataSource } from 'typeorm';

export async function rollBackTo(database: DataSource, migration: string) {
  const applied: { name: string }[] = await database.query('SELECT name FROM migrations ORDER BY id DESC');
  const index = applied.findIndex(({ name }) => name === migration);
  if (index < 0) throw new Error(`Migration ${migration} is missing.`);
  for (let count = 0; count < index; count++) await database.undoLastMigration();
}
