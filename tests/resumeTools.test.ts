import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDatabase } from "../src/database/connection.js";
import { MIGRATIONS, getSchemaVersion, runMigrations } from "../src/database/schema.js";
import { createServer } from "../src/server.js";
import { createDbServices } from "../src/services/container.js";
import { RESUME_GUARDRAILS } from "../src/tools/resumeFormat.js";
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
  it("advertises the five resume tools with honest annotations", async () => {
    const client = await connect(":memory:");
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    for (const n of ["get_resume_evidence", "search_resume_evidence", "propose_resume_update"]) {
      expect(byName[n]?.annotations?.readOnlyHint, n).toBe(true);
    }
    expect(byName["save_resume_evidence"]?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName["update_resume_evidence"]?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(tools).toHaveLength(26);
    expect(tools.some((t) => /delete|remove/i.test(t.name))).toBe(false);
  });

  it("has no tool that writes a resume file", async () => {
    const client = await connect(":memory:");
    const { tools } = await client.listTools();
    expect(tools.filter((t) => /resume/i.test(t.name)).map((t) => t.name).sort()).toEqual([
      "get_resume_evidence",
      "propose_resume_update",
      "save_resume_evidence",
      "search_resume_evidence",
      "update_resume_evidence",
    ]);
  });
});

describe("resume evidence over MCP", () => {
  it("saves, gets, searches and updates evidence", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });

    const saved = await call(client, "save_resume_evidence", {
      title: "Built dev-companion",
      description: "Designed and built a local MCP server in TypeScript.",
      project: "app",
      skills: ["TypeScript", "MCP"],
      supporting_details: "26 tools, 200+ automated tests",
      date_recorded: "2026-12-01",
    });
    expect(saved.isError).toBe(false);
    expect(saved.text).toBe(
      'Saved resume evidence 1: "Built dev-companion" (project: app; skills: typescript, mcp; work done: 2026-12-01)',
    );

    const got = await call(client, "get_resume_evidence", { id: 1 });
    expect(got.text).toContain("Evidence 1: Built dev-companion");
    expect(got.text).toContain("26 tools, 200+ automated tests");

    const found = await call(client, "search_resume_evidence", { query: "typescript server" });
    expect(found.text).toContain("[1] Built dev-companion");
    expect(found.text).toContain("Showing 1-1 of 1 evidence items.");

    const upd = await call(client, "update_resume_evidence", { id: 1, supporting_details: "28 tools" });
    expect(upd.text).toContain("Updated resume evidence 1");
    expect((await call(client, "get_resume_evidence", { id: 1 })).text).toContain("28 tools");
  });

  it("lists everything when search has no query, and filters by skill", async () => {
    const client = await connect(":memory:");
    await call(client, "save_resume_evidence", { title: "A", description: "a", skills: ["go"] });
    await call(client, "save_resume_evidence", { title: "B", description: "b", skills: ["rust"] });
    expect((await call(client, "search_resume_evidence")).text).toContain("of 2 evidence items");
    const onlyGo = await call(client, "search_resume_evidence", { skill: "go" });
    expect(onlyGo.text).toContain("[1] A");
    expect(onlyGo.text).not.toContain("[2] B");
    expect((await call(client, "search_resume_evidence", { query: "zzz" })).text).toBe('No resume evidence matches "zzz".');
    expect((await call(client, "search_resume_evidence", { skill: "none-such" })).text).toBe("No resume evidence found.");
  });

  it("returns clear tool errors, never a crash", async () => {
    const client = await connect(":memory:");
    const bad = await call(client, "save_resume_evidence", { title: "t", description: "d", date_recorded: "2026-02-30" });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toContain("Invalid date");
    expect((await call(client, "get_resume_evidence", { id: 42 })).text).toContain("No resume evidence with id 42");
    expect((await call(client, "update_resume_evidence", { id: 1 })).isError).toBe(true);
    expect((await call(client, "save_resume_evidence", { title: "", description: "d" })).isError).toBe(true);
    expect((await call(client, "save_resume_evidence", { title: "t", description: "d", skills: Array(11).fill("x") })).isError).toBe(true);
  });
});

describe("propose_resume_update", () => {
  it("returns the matching evidence and the guardrails", async () => {
    const client = await connect(":memory:");
    await call(client, "save_resume_evidence", {
      title: "Cut build time",
      description: "Split the build into two steps.",
      supporting_details: "Build went from 9 min to 4 min (CI logs)",
      skills: ["ci"],
      date_recorded: "2026-04-02",
    });
    await call(client, "save_resume_evidence", { title: "Unrelated", description: "Other", skills: ["design"] });

    const r = await call(client, "propose_resume_update", { focus: "my CI bullet", skill: "ci" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Resume update request: my CI bullet");
    expect(r.text).toContain("[E1] Cut build time");
    expect(r.text).toContain("Build went from 9 min to 4 min (CI logs)");
    expect(r.text).not.toContain("Unrelated");
    expect(r.text).toContain(RESUME_GUARDRAILS);
  });

  it("the guardrails forbid invention and require approval and citations", () => {
    expect(RESUME_GUARDRAILS).toMatch(/ONLY the facts/);
    expect(RESUME_GUARDRAILS).toMatch(/invent metrics/);
    expect(RESUME_GUARDRAILS).toMatch(/Cite the evidence id/);
    expect(RESUME_GUARDRAILS).toMatch(/wait for approval/);
    expect(RESUME_GUARDRAILS).toMatch(/Do not edit any resume file/);
  });

  it("with no evidence, refuses to ground anything and sends no guardrail-less invention", async () => {
    const client = await connect(":memory:");
    const r = await call(client, "propose_resume_update", { focus: "backend bullets" });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("nothing to ground a suggestion on");
    expect(r.text).toContain("Do NOT write resume bullets from guesswork");
    expect(r.text).not.toContain("[E");
  });

  it("says when more evidence exists than was included", async () => {
    const client = await connect(":memory:");
    for (let i = 1; i <= 3; i++) await call(client, "save_resume_evidence", { title: `Item ${i}`, description: "d" });
    const r = await call(client, "propose_resume_update", { limit: 2 });
    expect(r.text).toContain("2 of 3 matching items");
    expect(r.text).toContain("1 more matching items were not included");
  });

  it("does not modify anything (read-only)", async () => {
    const client = await connect(":memory:");
    await call(client, "save_resume_evidence", { title: "t", description: "d" });
    const before = (await call(client, "get_resume_evidence", { id: 1 })).text;
    await call(client, "propose_resume_update", {});
    expect((await call(client, "get_resume_evidence", { id: 1 })).text).toBe(before);
  });
});

describe("persistence and upgrades", () => {
  it("keeps evidence after a restart", async () => {
    const file = path.join(base, "persist.db");
    const first = await connect(file);
    await call(first, "save_resume_evidence", { title: "Remember me", description: "persisted" });
    await first.close();
    dbs.pop()!.close();
    clients.length = 0;

    const second = await connect(file);
    expect((await call(second, "get_resume_evidence", { id: 1 })).text).toContain("Remember me");
  });

  it("upgrades a version-3 database (from before Phase 5) without losing notes", () => {
    const file = path.join(base, "v3.db");
    const old = new DatabaseSync(file);
    runMigrations(old, MIGRATIONS.slice(0, 3)); // exactly what the Phase 4 server created
    expect(getSchemaVersion(old)).toBe(3);
    old
      .prepare("INSERT INTO development_notes (title, content, created_at, updated_at) VALUES (?, ?, ?, ?)")
      .run("old note", "kept", "2026-12-10", "2026-12-10");
    old.close();

    const upgraded = openDatabase(file);
    dbs.push(upgraded);
    expect(getSchemaVersion(upgraded)).toBe(4);
    const services = createDbServices(upgraded);
    expect(services.notes.getNote(1).title).toBe("old note");
    expect(services.evidence.saveEvidence({ title: "new", description: "d" }).id).toBe(1);
  });
});
