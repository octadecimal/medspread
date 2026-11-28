import type { DataSource } from 'typeorm';

export async function rollBackTo(database: DataSource, migration: string) {
  const applied: { name: string }[] = await database.query('SELECT name FROM migrations ORDER BY id DESC');
  const index = applied.findIndex(({ name }) => name === migration);
  if (index < 0) throw new Error(`Migration ${migration} is missing.`);
  for (let count = 0; count < index; count++) await database.undoLastMigration();
}

export async function omitSnapshotsFromLegacyFixture(database: DataSource) {
  // The fixture uses current HTTP writes to create rows from before medication snapshots existed.
  await database.transaction(async (manager) => {
    const [{ sql }] = await manager.query("SELECT sql FROM sqlite_master WHERE name = 'administration_event_no_update'");
    await manager.query('DROP TRIGGER administration_event_no_update');
    await manager.query("UPDATE administration_event SET correction_medication_name = NULL, correction_strength_form = NULL WHERE kind = 'recorded'");
    await manager.query(sql);
  });
}
