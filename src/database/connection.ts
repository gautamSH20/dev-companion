import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { runMigrations } from "./schema.js";

/**
 * Opens (creating if needed) the SQLite database, enforces foreign keys and
 * brings the schema up to date. Pass ":memory:" for a throwaway database
 * (used by tests and as the default when none is injected).
 */
export function openDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  // Foreign keys are OFF by default in SQLite and must be enabled per connection.
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 3000");
  runMigrations(db);
  return db;
}
