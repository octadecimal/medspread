import { Subject } from 'rxjs';
import type { DataSource } from 'typeorm';

type DayChange = { patientId?: string; revoked?: true };
const sources = new WeakMap<DataSource, Subject<DayChange>>();

// shortcut: live signals share the API process with the SQLite writer; use shared delivery for multiple API processes.
export function myDayChanges(database: DataSource) {
  let source = sources.get(database);
  if (!source) {
    source = new Subject<DayChange>();
    sources.set(database, source);
  }
  return source;
}
