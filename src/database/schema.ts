import type { DatabaseSync } from "node:sqlite";

/**
 * Versioned migrations. SQLite keeps a built-in integer, `PRAGMA user_version`,
 * in the database file. It starts at 0. We apply every migration whose version
 * is higher than the stored one, in order, each in its own transaction, and
 * bump user_version as part of that transaction.
 *
 * RULE: never edit a migration that has shipped. Add a new one instead.
 */
export interface Migration {
  version: number;
  description: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    description: "projects table (local folders and their GitHub link)",
    sql: `
      CREATE TABLE projects (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        name        TEXT NOT NULL COLLATE NOCASE UNIQUE,
        description TEXT,
        github_url  TEXT,
        local_path  TEXT,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      -- One record per local folder and per GitHub repo: this is what prevents duplicates.
      CREATE UNIQUE INDEX idx_projects_local_path ON projects(local_path COLLATE NOCASE)
        WHERE local_path IS NOT NULL;
      CREATE UNIQUE INDEX idx_projects_github_url ON projects(github_url COLLATE NOCASE)
        WHERE github_url IS NOT NULL;
    `,
  },
  {
    version: 2,
    description: "development_notes table",
    sql: `
      CREATE TABLE development_notes (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        title      TEXT NOT NULL,
        content    TEXT NOT NULL,
        -- Optional link to a project. The foreign key guarantees it points at a real project.
        project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        -- JSON array of lowercase strings, e.g. ["react","bug"]
        tags       TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_notes_project ON development_notes(project_id);
      CREATE INDEX idx_notes_updated ON development_notes(updated_at);
    `,
  },
  {
    version: 3,
    description: "project_ideas table",
    sql: `
      CREATE TABLE project_ideas (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        title       TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        project_id  INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        -- The database itself rejects any status outside this list.
        status      TEXT NOT NULL DEFAULT 'Backlog'
                    CHECK (status IN ('Backlog', 'Planned', 'In Progress', 'Completed', 'Archived')),
        tags        TEXT NOT NULL DEFAULT '[]',
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL
      );
      CREATE INDEX idx_ideas_project ON project_ideas(project_id);
      CREATE INDEX idx_ideas_status ON project_ideas(status);
      CREATE INDEX idx_ideas_updated ON project_ideas(updated_at);
    `,
  },
  {
    version: 4,
    description: "resume_evidence table",
    sql: `
      CREATE TABLE resume_evidence (
        id                 INTEGER PRIMARY KEY AUTOINCREMENT,
        title              TEXT NOT NULL,
        -- What was achieved, in the user's own factual words.
        description        TEXT NOT NULL,
        project_id         INTEGER REFERENCES projects(id) ON DELETE SET NULL,
        -- JSON array of lowercase strings, e.g. ["typescript","sqlite"]
        skills             TEXT NOT NULL DEFAULT '[]',
        -- Proof: numbers, links, outcomes. Only facts the user supplied.
        supporting_details TEXT NOT NULL DEFAULT '',
        -- The day the work happened (YYYY-MM-DD), not the day it was recorded.
        date_recorded      TEXT NOT NULL,
        created_at         TEXT NOT NULL,
        updated_at         TEXT NOT NULL
      );
      CREATE INDEX idx_evidence_project ON resume_evidence(project_id);
      CREATE INDEX idx_evidence_date ON resume_evidence(date_recorded);
    `,
  },
];

export function getSchemaVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get() as { user_version: number };
  return row.user_version;
}

/** Applies pending migrations. Returns the schema version afterwards. */
export function runMigrations(db: DatabaseSync, migrations: Migration[] = MIGRATIONS): number {
  const sorted = [...migrations].sort((a, b) => a.version - b.version);
  sorted.forEach((m, i) => {
    if (m.version !== i + 1) {
      throw new Error(`Migrations must be numbered 1, 2, 3... without gaps (found ${m.version} at position ${i + 1}).`);
    }
  });

  const current = getSchemaVersion(db);
  const latest = sorted.length;
  if (current > latest) {
    throw new Error(
      `The database is at schema version ${current}, newer than this version of Dev Companion understands (${latest}). Update the server.`,
    );
  }

  for (const migration of sorted.filter((m) => m.version > current)) {
    db.exec("BEGIN");
    try {
      db.exec(migration.sql);
      // user_version cannot be set with a bound parameter; the value is our own integer.
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
  return getSchemaVersion(db);
}
