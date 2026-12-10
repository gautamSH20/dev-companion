import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDatabase } from "../src/database/connection.js";
import { MIGRATIONS, getSchemaVersion, runMigrations } from "../src/database/schema.js";
import { createServer } from "../src/server.js";
import { createDbServices } from "../src/services/container.js";
import { cleanupTemp, makeTempDir, writeFiles } from "./helpers.js";

let base: string;
let appDir: string;
const clients: Client[] = [];
const dbs: DatabaseSync[] = [];

async function connect(file: string): Promise<Client> {
  const db = openDatabase(file);
  dbs.push(db);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer(createDbServices(db)).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  clients.push(client);
  return client;
}

/** Calls a tool. Schema rejections may throw or return isError; normalise both. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  try {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as Array<{ text: string }>)[0]!.text };
  } catch (err) {
    return { isError: true, text: (err as Error).message };
  }
}

beforeEach(() => {
  base = makeTempDir();
  appDir = path.join(base, "my-app");
  writeFiles(appDir, { "README.md": "# App" });
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  for (const db of dbs.splice(0)) db.close();
  cleanupTemp();
});

describe("tool registration", () => {
  it("advertises the knowledge tools with sensible annotations", async () => {
    const client = await connect(":memory:");
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    const readOnly = [
      "search_development_notes",
      "get_development_note",
      "list_development_notes",
      "list_note_tags",
      "search_project_ideas",
      "list_project_ideas",
    ];
    const saves = ["save_development_note", "save_project_idea"];
    const updates = ["update_development_note", "update_project_idea"];

    for (const n of readOnly) expect(byName[n]?.annotations?.readOnlyHint, n).toBe(true);
    for (const n of saves) {
      expect(byName[n]?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    }
    for (const n of updates) {
      expect(byName[n]?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
    }
    // No delete tools exist in V1.
    expect(tools.some((t) => /delete|remove/i.test(t.name))).toBe(false);
  });
});

describe("development notes over MCP", () => {
  it("saves, gets, lists and searches a note", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });

    const saved = await call(client, "save_development_note", {
      title: "Why SQLite",
      content: "Chose node:sqlite because it has no native build step on Node 26.",
      project: "app",
      tags: ["Database", "decision"],
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toContain('Saved note 1: "Why SQLite"');
    expect(saved.text).toContain("tags: database, decision");

    const got = await call(client, "get_development_note", { id: 1 });
    expect(got.text).toContain("Project: app");
    expect(got.text).toContain("no native build step");

    const listed = await call(client, "list_development_notes", {});
    expect(listed.text).toContain("[1] Why SQLite");
    expect(listed.text).toContain("Showing 1-1 of 1 notes");

    const found = await call(client, "search_development_notes", { query: "native build" });
    expect(found.text).toContain("[1] Why SQLite");
    expect(found.text).toContain("native build step");

    expect((await call(client, "search_development_notes", { query: "nothing here" })).text).toBe(
      'No notes match "nothing here".',
    );
    expect((await call(client, "list_development_notes", { tag: "decision" })).text).toContain("[1]");
    expect((await call(client, "list_development_notes", { tag: "dec" })).text).toBe("No notes found.");
  });

  it("updates a note and unlinks its project", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });
    await call(client, "save_development_note", { title: "Draft", content: "v1", project: "app" });

    const updated = await call(client, "update_development_note", { id: 1, content: "v2", project: null });
    expect(updated.text).toContain('Updated note 1: "Draft" (project: none');
    const got = await call(client, "get_development_note", { id: 1 });
    expect(got.text).toContain("v2");
    expect(got.text).toContain("Project: none");
  });

  it("pages through results and says how to continue", async () => {
    const client = await connect(":memory:");
    for (let i = 1; i <= 5; i++) await call(client, "save_development_note", { title: `n${i}`, content: "c" });
    const page = await call(client, "list_development_notes", { limit: 2 });
    expect(page.text).toContain("Showing 1-2 of 5 notes. Use offset 2 to see more.");
    const next = await call(client, "list_development_notes", { limit: 2, offset: 4 });
    expect(next.text).toContain("Showing 5-5 of 5 notes.");
    expect(next.text).not.toContain("Use offset");
  });

  it("reports errors as tool errors with readable messages", async () => {
    const client = await connect(":memory:");
    expect(await call(client, "get_development_note", { id: 42 })).toMatchObject({ isError: true });
    expect((await call(client, "get_development_note", { id: 42 })).text).toMatch(/No note with id 42/);
    expect((await call(client, "save_development_note", { title: "t", content: "c", project: "ghost" })).text).toMatch(
      /No registered project/,
    );
    expect((await call(client, "update_development_note", { id: 1 })).isError).toBe(true);
  });

  it("rejects invalid arguments before any service code runs", async () => {
    const client = await connect(":memory:");
    const bad: Array<[string, Record<string, unknown>]> = [
      ["save_development_note", {}],
      ["save_development_note", { title: "", content: "c" }],
      ["save_development_note", { title: "t", content: "c".repeat(20_001) }],
      ["save_development_note", { title: "t", content: "c", tags: Array(11).fill("x") }],
      ["save_development_note", { title: "t", content: "c", tags: [42] }],
      ["get_development_note", { id: 0 }],
      ["get_development_note", { id: "1" }],
      ["get_development_note", { id: 1.5 }],
      ["search_development_notes", { query: "a" }],
      ["list_development_notes", { limit: 51 }],
      ["list_development_notes", { offset: -1 }],
    ];
    for (const [name, args] of bad) {
      expect((await call(client, name, args)).isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }
    expect((await call(client, "list_development_notes")).text).toBe("No notes found.");
  });

  it("lists tags with counts, most used first", async () => {
    const client = await connect(":memory:");
    await call(client, "save_development_note", { title: "a", content: "c", tags: ["react", "bug"] });
    await call(client, "save_development_note", { title: "b", content: "c", tags: ["React", "ui"] });
    await call(client, "save_development_note", { title: "c", content: "c", tags: ["bug", "react"] });

    const result = await call(client, "list_note_tags");
    expect(result.isError).toBe(false);
    expect(result.text.split("\n")).toEqual(["3 tag(s) in use:", "react: 3 notes", "bug: 2 notes", "ui: 1 note"]);
  });

  it("says so when no tags are in use", async () => {
    const client = await connect(":memory:");
    expect((await call(client, "list_note_tags")).text).toBe("No tags are in use yet.");
    await call(client, "save_development_note", { title: "untagged", content: "c" });
    expect((await call(client, "list_note_tags")).text).toBe("No tags are in use yet.");
  });

  it("rejects invalid tag characters with a clear message", async () => {
    const client = await connect(":memory:");
    const r = await call(client, "save_development_note", { title: "t", content: "c", tags: ['bad"tag'] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Invalid tag/);
  });
});

describe("project ideas over MCP", () => {
  it("saves, lists, searches and updates an idea", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });

    const saved = await call(client, "save_project_idea", {
      title: "Offline mode",
      description: "Cache repositories locally so the app works without network.",
      project: "app",
      tags: ["mobile"],
    });
    expect(saved.text).toContain('Saved idea 1: "Offline mode" [Backlog]');

    await call(client, "save_project_idea", { title: "Dark mode", status: "Planned" });

    expect((await call(client, "list_project_ideas", { status: "Backlog" })).text).toContain("Offline mode");
    expect((await call(client, "list_project_ideas", { status: "Backlog" })).text).not.toContain("Dark mode");
    expect((await call(client, "list_project_ideas", { project: "app" })).text).toContain("[1] Offline mode [Backlog]");
    expect((await call(client, "search_project_ideas", { query: "without network" })).text).toContain("Offline mode");
    expect((await call(client, "search_project_ideas", { query: "zzzz" })).text).toBe('No ideas match "zzzz".');

    const moved = await call(client, "update_project_idea", { id: 1, status: "In Progress" });
    expect(moved.text).toContain("[In Progress]");
    expect((await call(client, "list_project_ideas", { status: "In Progress" })).text).toContain("Offline mode");
  });

  it("accepts all five statuses and rejects others", async () => {
    const client = await connect(":memory:");
    for (const status of ["Backlog", "Planned", "In Progress", "Completed", "Archived"]) {
      expect((await call(client, "save_project_idea", { title: status, status })).isError, status).toBe(false);
    }
    expect((await call(client, "save_project_idea", { title: "x", status: "Done" })).isError).toBe(true);
    expect((await call(client, "save_project_idea", { title: "x", status: "backlog" })).isError).toBe(true);
    expect((await call(client, "list_project_ideas", { status: "Nope" })).isError).toBe(true);
    expect((await call(client, "update_project_idea", { id: 1, status: "Nope" })).isError).toBe(true);
    expect((await call(client, "list_project_ideas")).text).toContain("Showing 1-5 of 5 ideas");
  });

  it("rejects invalid arguments and unknown ids", async () => {
    const client = await connect(":memory:");
    expect((await call(client, "save_project_idea", {})).isError).toBe(true);
    expect((await call(client, "save_project_idea", { title: "t", tags: ["bad;tag"] })).isError).toBe(true);
    expect((await call(client, "update_project_idea", { id: 99, title: "x" })).text).toMatch(/No idea with id 99/);
    expect((await call(client, "update_project_idea", { id: 1 })).isError).toBe(true);
  });
});

describe("project overview shows linked notes", () => {
  it("lists recent notes for a project", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });

    expect((await call(client, "get_project_overview", { project: "app" })).text).toContain(
      "Development notes: none linked",
    );
    await call(client, "save_development_note", { title: "Linked note", content: "c", project: "app" });
    await call(client, "save_development_note", { title: "Unlinked note", content: "c" });

    const overview = await call(client, "get_project_overview", { project: "app" });
    expect(overview.text).toContain("Development notes (1 most recent of 1");
    expect(overview.text).toContain("[1] Linked note");
    expect(overview.text).not.toContain("Unlinked note");
  });
});

describe("persistence and upgrades", () => {
  it("notes and ideas survive a server restart", async () => {
    const file = path.join(base, "data", "dc.db");
    const first = await connect(file);
    await call(first, "register_project", { local_path: appDir, name: "app" });
    await call(first, "save_development_note", { title: "Remember me", content: "still here", project: "app", tags: ["keep"] });
    await call(first, "save_project_idea", { title: "Future thing", status: "Planned" });
    await first.close();
    dbs.splice(0).forEach((db) => db.close()); // fully release the file, as a stopped server would

    const second = await connect(file); // new process, same file
    const note = await call(second, "get_development_note", { id: 1 });
    expect(note.text).toContain("Remember me");
    expect(note.text).toContain("Project: app");
    expect(note.text).toContain("Tags: keep");
    expect((await call(second, "list_project_ideas", { status: "Planned" })).text).toContain("Future thing");
    expect((await call(second, "search_development_notes", { query: "still here" })).text).toContain("Remember me");
  });

  it("upgrades a version-1 database (from before Phase 4) without losing projects", () => {
    const file = path.join(base, "old.db");
    const old = new DatabaseSync(file);
    runMigrations(old, MIGRATIONS.slice(0, 1)); // exactly what the Phase 3 server created
    expect(getSchemaVersion(old)).toBe(1);
    old
      .prepare("INSERT INTO projects (name, local_path, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run("legacy", appDir, "2026-12-10", "2026-12-10");
    old.close();

    const upgraded = openDatabase(file);
    dbs.push(upgraded);
    expect(getSchemaVersion(upgraded)).toBe(MIGRATIONS.length);
    const services = createDbServices(upgraded);
    expect(services.projects.listProjects().map((p) => p.name)).toEqual(["legacy"]);
    expect(services.notes.saveNote({ title: "post-upgrade", content: "c", project: "legacy" }).projectName).toBe("legacy");
    expect(upgraded.prepare("SELECT COUNT(*) AS n FROM project_ideas").get()).toMatchObject({ n: 0 });
  });
});
