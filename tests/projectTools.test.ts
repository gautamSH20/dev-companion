import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openDatabase } from "../src/database/connection.js";
import { createServer } from "../src/server.js";
import { createProjectService } from "../src/services/projectService.js";
import { cleanupTemp, makeTempDir, writeFiles } from "./helpers.js";

let base: string;
let appDir: string;
let dbFile: string;
const openClients: Client[] = [];
const openDbs: DatabaseSync[] = [];

async function connect(file: string): Promise<Client> {
  const db = openDatabase(file);
  openDbs.push(db);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ projects: createProjectService(db) }).connect(serverSide);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(clientSide);
  openClients.push(client);
  return client;
}

const textOf = (r: Awaited<ReturnType<Client["callTool"]>>) =>
  (r.content as Array<{ type: string; text: string }>)[0]!.text;

/** Calls a tool; schema rejections may throw or come back as isError. Normalise both. */
async function call(client: Client, name: string, args: Record<string, unknown>) {
  try {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: textOf(r) };
  } catch (err) {
    return { isError: true, text: (err as Error).message };
  }
}

beforeEach(() => {
  base = makeTempDir();
  appDir = path.join(base, "my-app");
  dbFile = path.join(base, "data", "dc.db");
  writeFiles(appDir, {
    "README.md": "# My app\nUses needle",
    "src/main.ts": "export const x = 1;",
    ".env": "SECRET=abc",
  });
  writeFiles(path.join(base, "outside"), { "private.txt": "private" });
});

afterEach(async () => {
  await Promise.all(openClients.splice(0).map((c) => c.close()));
  // Windows cannot delete a SQLite file while a connection is open.
  for (const db of openDbs.splice(0)) db.close();
  cleanupTemp();
});

describe("project tools over MCP", () => {
  it("advertises five project tools with correct annotations", async () => {
    const client = await connect(":memory:");
    const { tools } = await client.listTools();
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));

    for (const name of ["list_local_projects", "get_project_overview", "search_project_files", "read_project_file"]) {
      expect(byName[name], name).toBeDefined();
      expect(byName[name]!.annotations?.readOnlyHint, name).toBe(true);
    }
    const register = byName["register_project"]!;
    expect(register.annotations?.readOnlyHint).toBe(false);
    expect(register.annotations?.destructiveHint).toBe(false);
    expect(register.description).toMatch(/GRANTS read access/);
  });

  it("supports the full flow: register, list, overview, search, read", async () => {
    const client = await connect(":memory:");

    const empty = await call(client, "list_local_projects", {});
    expect(empty.text).toMatch(/No projects are registered/);

    const reg = await call(client, "register_project", {
      local_path: appDir,
      name: "app",
      description: "Demo",
      github_repo: "octo/app",
    });
    expect(reg.isError).toBe(false);
    expect(reg.text).toContain("Registered project");
    expect(reg.text).toContain("https://github.com/octo/app");

    expect((await call(client, "list_local_projects", {})).text).toContain("[1] app");

    const overview = await call(client, "get_project_overview", { project: "app" });
    expect(overview.text).toContain("README.md");
    expect(overview.text).toContain("src/");
    expect(overview.text).not.toContain(".env");

    const search = await call(client, "search_project_files", { project: "app", query: "needle" });
    expect(search.text).toContain("README.md:2: Uses needle");

    const read = await call(client, "read_project_file", { project: "1", path: "src/main.ts" });
    expect(read.text).toContain("export const x = 1;");
  });

  it("re-registering reports an update, not a duplicate", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir });
    const again = await call(client, "register_project", { local_path: appDir, description: "new" });
    expect(again.text).toContain("Updated existing project");
    expect((await call(client, "list_local_projects", {})).text).toContain("1 registered project");
  });

  it("refuses secrets, traversal and unregistered access as tool errors", async () => {
    const client = await connect(":memory:");
    await call(client, "register_project", { local_path: appDir, name: "app" });

    for (const p of [".env", "../outside/private.txt", "C:\\Windows\\win.ini", "..\\outside\\private.txt"]) {
      const r = await call(client, "read_project_file", { project: "app", path: p });
      expect(r.isError, p).toBe(true);
      expect(r.text, p).not.toContain("SECRET=abc");
      expect(r.text, p).not.toContain("private");
    }
    expect((await call(client, "read_project_file", { project: "nope", path: "README.md" })).isError).toBe(true);
    expect((await call(client, "search_project_files", { project: "app", query: "SECRET=abc" })).text).toMatch(/No matches/);
  });

  it("rejects invalid arguments before any service code runs", async () => {
    const client = await connect(":memory:");
    const bad: Array<[string, Record<string, unknown>]> = [
      ["register_project", {}],
      ["register_project", { local_path: appDir, github_repo: "not a repo" }],
      ["register_project", { local_path: appDir, github_repo: "a/../b" }],
      ["search_project_files", { project: "x", query: "a" }], // too short
      ["search_project_files", { project: "x", query: "q".repeat(201) }],
      ["read_project_file", { project: "x" }],
      ["get_project_overview", { project: 42 }],
    ];
    for (const [name, args] of bad) {
      expect((await call(client, name, args)).isError, `${name} ${JSON.stringify(args)}`).toBe(true);
    }
    expect((await call(client, "list_local_projects", {})).text).toMatch(/No projects are registered/);
  });

  it("registered projects survive a server restart", async () => {
    const first = await connect(dbFile);
    await call(first, "register_project", { local_path: appDir, name: "persistent" });
    await first.close();

    const second = await connect(dbFile); // new connection to the same file = restart
    const list = await call(second, "list_local_projects", {});
    expect(list.text).toContain("persistent");
    expect((await call(second, "read_project_file", { project: "persistent", path: "src/main.ts" })).isError).toBe(false);
  });
});
