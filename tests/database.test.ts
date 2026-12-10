import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/database/connection.js";
import { MIGRATIONS, getSchemaVersion, runMigrations } from "../src/database/schema.js";
import { cleanupTemp, makeTempDir } from "./helpers.js";

afterEach(cleanupTemp);

describe("migrations", () => {
  it("brings a new database to the latest version", () => {
    const db = new DatabaseSync(":memory:");
    expect(getSchemaVersion(db)).toBe(0);
    expect(runMigrations(db)).toBe(MIGRATIONS.length);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'projects'").get()).toBeDefined();
  });

  it("is idempotent: running twice changes nothing", () => {
    const db = new DatabaseSync(":memory:");
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
    expect(getSchemaVersion(db)).toBe(MIGRATIONS.length);
  });

  it("applies only pending migrations, in order", () => {
    const db = new DatabaseSync(":memory:");
    runMigrations(db, [{ version: 1, description: "a", sql: "CREATE TABLE a (id INTEGER)" }]);
    runMigrations(db, [
      { version: 1, description: "a", sql: "CREATE TABLE a (id INTEGER)" }, // would fail if re-run
      { version: 2, description: "b", sql: "CREATE TABLE b (id INTEGER)" },
    ]);
    expect(getSchemaVersion(db)).toBe(2);
  });

  it("rolls back a failing migration and keeps the old version", () => {
    const db = new DatabaseSync(":memory:");
    runMigrations(db, [{ version: 1, description: "a", sql: "CREATE TABLE a (id INTEGER)" }]);
    expect(() =>
      runMigrations(db, [
        { version: 1, description: "a", sql: "CREATE TABLE a (id INTEGER)" },
        { version: 2, description: "bad", sql: "CREATE TABLE b (id INTEGER); THIS IS NOT SQL;" },
      ]),
    ).toThrow();
    expect(getSchemaVersion(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'b'").get()).toBeUndefined();
  });

  it("refuses a database from a newer version of the app", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA user_version = 99");
    expect(() => runMigrations(db)).toThrow(/newer than this version/);
  });

  it("rejects migrations with gaps in numbering", () => {
    const db = new DatabaseSync(":memory:");
    expect(() => runMigrations(db, [{ version: 2, description: "x", sql: "SELECT 1" }])).toThrow(/without gaps/);
  });
});

describe("openDatabase", () => {
  it("enables foreign keys", () => {
    const db = openDatabase(":memory:");
    expect((db.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number }).foreign_keys).toBe(1);
  });

  it("creates missing folders and persists data across reopen", () => {
    const file = path.join(makeTempDir(), "nested", "data", "test.db");
    const first = openDatabase(file);
    first
      .prepare("INSERT INTO projects (name, created_at, updated_at) VALUES (?, ?, ?)")
      .run("persisted", "2026-01-01", "2026-01-01");
    first.close();

    const second = openDatabase(file); // simulates a server restart
    const row = second.prepare("SELECT name FROM projects").get() as { name: string };
    expect(row.name).toBe("persisted");
    second.close();
  });

  it("enforces unique project names case-insensitively", () => {
    const db = openDatabase(":memory:");
    const insert = db.prepare("INSERT INTO projects (name, created_at, updated_at) VALUES (?, 'x', 'x')");
    insert.run("Alpha");
    expect(() => insert.run("alpha")).toThrow(/UNIQUE/i);
  });
});
