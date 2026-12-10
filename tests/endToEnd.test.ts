import { readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { openDatabase } from "../src/database/connection.js";
import { createServer } from "../src/server.js";
import { createDbServices } from "../src/services/container.js";
import { createGithubService } from "../src/services/githubService.js";
import { cleanupTemp, makeTempDir, writeFiles } from "./helpers.js";

const TOKEN = "ghp_FAKE_e2e_token_must_never_leak_0123456789";
const README = "# Alpha\n\nA small demo project.";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/github/${name}.json`, import.meta.url), "utf8"));

/** A fake GitHub: canned answers keyed by URL path. */
const fakeGithub = (async (input: URL | string) => {
  const { pathname } = new URL(String(input));
  const routes: Record<string, unknown> = {
    "/user/repos": fixture("repos"),
    "/repos/octo/alpha/readme": {
      path: "README.md",
      encoding: "base64",
      content: Buffer.from(README).toString("base64"),
    },
  };
  return pathname in routes
    ? new Response(JSON.stringify(routes[pathname]), { status: 200 })
    : new Response("{}", { status: 404 });
}) as typeof fetch;

/** Calls a tool; schema rejections may throw or return isError, so normalise both. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  try {
    const r = await client.callTool({ name, arguments: args });
    return { isError: Boolean(r.isError), text: (r.content as Array<{ text: string }>)[0]!.text };
  } catch (err) {
    return { isError: true, text: (err as Error).message };
  }
}

let base: string;
let appDir: string;
const clients: Client[] = [];
const dbs: DatabaseSync[] = [];

/** One "run" of the server on a database file: what Claude Code does when it starts it. */
async function startServer(dbFile: string): Promise<{ client: Client; db: DatabaseSync }> {
  const db = openDatabase(dbFile);
  dbs.push(db);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({
    github: createGithubService({ token: TOKEN, fetch: fakeGithub }),
    ...createDbServices(db),
  }).connect(serverSide);
  const client = new Client({ name: "e2e", version: "0" });
  await client.connect(clientSide);
  clients.push(client);
  return { client, db };
}

async function stopServer(run: { client: Client; db: DatabaseSync }): Promise<void> {
  await run.client.close();
  run.db.close();
  clients.splice(clients.indexOf(run.client), 1);
  dbs.splice(dbs.indexOf(run.db), 1);
}

beforeEach(() => {
  base = makeTempDir();
  appDir = path.join(base, "my-app");
  writeFiles(appDir, {
    "README.md": "# My app\nUses the zebra-pattern for routing.",
    "src/main.ts": "export const zebra = 1;",
    ".env": "SECRET=zebra-in-env",
    "logs/debug.log": "token=zebra-in-log",
  });
});

afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()));
  for (const db of dbs.splice(0)) db.close();
  cleanupTemp();
});

describe("PRD section 10 end-to-end workflow (in-process, fake GitHub)", () => {
  it("runs all ten steps, including a server restart", async () => {
    const dbFile = path.join(base, "e2e.db");

    // 1. Connect: the handshake works and tools are advertised.
    let run = await startServer(dbFile);
    let client = run.client;
    expect((await client.listTools()).tools.length).toBeGreaterThanOrEqual(26);

    // 2. List GitHub repositories.
    const repos = await call(client, "list_repositories", {});
    expect(repos.isError).toBe(false);
    expect(repos.text).toContain("octo/alpha");

    // 3. Retrieve a repository README.
    const readme = await call(client, "get_repository_readme", { owner: "octo", repo: "alpha" });
    expect(readme.isError).toBe(false);
    expect(readme.text).toContain("A small demo project.");

    // 4. Register a local project.
    const reg = await call(client, "register_project", { local_path: appDir, name: "my-app" });
    expect(reg.isError).toBe(false);

    // 5. Search permitted project files (and never the blocked ones).
    const search = await call(client, "search_project_files", { project: "my-app", query: "zebra" });
    expect(search.text).toContain("src/main.ts");
    expect(search.text).toContain("README.md");
    expect(search.text).not.toContain(".env");
    expect(search.text).not.toContain("debug.log");
    expect(search.text).not.toContain("zebra-in-env");
    expect(search.text).not.toContain("zebra-in-log");

    // 6. Save a development note.  7. Retrieve it.
    const saved = await call(client, "save_development_note", {
      title: "Routing decision",
      content: "Chose the zebra pattern for routing because it keeps handlers small.",
      project: "my-app",
      tags: ["routing"],
    });
    expect(saved.isError).toBe(false);
    expect((await call(client, "get_development_note", { id: 1 })).text).toContain("zebra pattern");

    // Evidence and an idea are saved too, so step 10 has something to ground on.
    await call(client, "save_resume_evidence", {
      title: "Designed routing",
      description: "Designed the routing approach for the app.",
      project: "my-app",
      skills: ["typescript"],
      supporting_details: "Handlers stayed under 50 lines",
      date_recorded: "2026-11-01",
    });
    await call(client, "save_project_idea", { title: "Add caching", status: "Planned", project: "my-app" });

    // 8. Restart the server (fresh server object, same database file).
    await stopServer(run);
    run = await startServer(dbFile);
    client = run.client;

    // 9. The note (and everything else) still exists.
    const again = await call(client, "get_development_note", { id: 1 });
    expect(again.text).toContain("Routing decision");
    expect((await call(client, "list_local_projects")).text).toContain("my-app");
    expect((await call(client, "list_project_ideas", { status: "Planned" })).text).toContain("Add caching");
    expect((await call(client, "get_project_overview", { project: "my-app" })).text).toContain("Routing decision");

    // 10. Retrieve resume evidence and get a grounded proposal.
    const proposal = await call(client, "propose_resume_update", { focus: "routing bullet", project: "my-app" });
    expect(proposal.isError).toBe(false);
    expect(proposal.text).toContain("[E1] Designed routing");
    expect(proposal.text).toContain("Handlers stayed under 50 lines");
    expect(proposal.text).toContain("Do not edit any resume file");
  });

  it("never lets the token appear in any tool result", async () => {
    const { client } = await startServer(path.join(base, "leak.db"));
    await call(client, "register_project", { local_path: appDir, name: "my-app" });
    const outputs = [
      await call(client, "list_repositories", {}),
      await call(client, "get_repository_readme", { owner: "octo", repo: "alpha" }),
      await call(client, "get_repository_details", { owner: "octo", repo: "missing" }), // a 404 error path
      await call(client, "list_local_projects"),
      await call(client, "get_project_overview", { project: "my-app" }),
      await call(client, "read_project_file", { project: "my-app", path: ".env" }),
    ];
    for (const o of outputs) expect(o.text).not.toContain(TOKEN);
  });
});

describe("real server process over STDIO", () => {
  const entry = path.resolve("src/index.ts");

  /** Starts the real server as a child process, the way Claude Code does. */
  function transportFor(dbFile: string, onStderr: (s: string) => void) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entry],
      cwd: path.resolve("."),
      // GITHUB_TOKEN is blanked so the developer's real .env token is never used by tests.
      env: { ...(process.env as Record<string, string>), GITHUB_TOKEN: "", DEVCOMPANION_DB_PATH: dbFile },
      stderr: "pipe",
    });
    transport.stderr?.on("data", (chunk) => onStderr(String(chunk)));
    return transport;
  }

  async function launch(dbFile: string) {
    let stderr = "";
    const client = new Client({ name: "e2e-stdio", version: "0" });
    await client.connect(transportFor(dbFile, (s) => (stderr += s)));
    return { client, stderr: () => stderr };
  }

  it("starts, lists tools, saves a note, and still has it after a real restart", async () => {
    const dbFile = path.join(base, "stdio.db");

    const first = await launch(dbFile);
    const { tools } = await first.client.listTools();
    expect(tools.map((t) => t.name)).toEqual(
      expect.arrayContaining(["ping", "list_repositories", "propose_resume_update"]),
    );
    expect(await call(first.client, "ping")).toMatchObject({ isError: false });
    // No GitHub token configured: a clear message, not a crash.
    const gh = await call(first.client, "list_repositories", {});
    expect(gh.isError).toBe(true);
    expect(gh.text).toContain("GitHub is not configured");

    await call(first.client, "register_project", { local_path: appDir, name: "my-app" });
    await call(first.client, "save_development_note", { title: "Survives restarts", content: "persisted by a real process" });
    await first.client.close(); // closes stdin; the child shuts down

    const second = await launch(dbFile);
    expect((await call(second.client, "get_development_note", { id: 1 })).text).toContain("Survives restarts");
    expect((await call(second.client, "list_local_projects")).text).toContain("my-app");
    // stdout carried only protocol messages (the client parsed everything); logs went to stderr.
    expect(second.stderr()).toContain("Dev Companion MCP server running on stdio");
    await second.client.close();
  }, 60_000);

  it("fails with a logged message (not a hang) when the database cannot be opened", async () => {
    // A folder where the database file should be.
    writeFiles(base, { "i-am-a-folder/x.txt": "x" });
    let stderr = "";
    const client = new Client({ name: "e2e-bad", version: "0" });
    await expect(client.connect(transportFor(path.join(base, "i-am-a-folder"), (s) => (stderr += s)))).rejects.toThrow();
    expect(stderr).toContain("startup");
    await client.close().catch(() => undefined);
  }, 60_000);
});
