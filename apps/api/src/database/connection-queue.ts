import type { DataSource } from 'typeorm';

const tails = new WeakMap<DataSource, Promise<unknown>>();

// SQLite query runners on a DataSource share one connection, including its transaction state.
export function onConnection<T>(database: DataSource, operation: () => Promise<T>): Promise<T> {
  const result = (tails.get(database) ?? Promise.resolve()).then(operation);
  tails.set(database, result.catch(() => undefined));
  return result;
}
