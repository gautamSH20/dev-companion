import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../src/server.js";
import type { GithubService } from "../src/services/githubService.js";
import { UserFacingError } from "../src/utils/errors.js";
import { formatCommits, formatRepoList } from "../src/tools/githubFormat.js";

const repo = {
  fullName: "octo/alpha",
  description: "Alpha project",
  language: "TypeScript",
  isPrivate: false,
  isFork: false,
  isArchived: false,
  stars: 7,
  license: "MIT",
  pushedAt: "2026-11-30T10:00:00Z",
  url: "https://github.com/octo/alpha",
};

const github: GithubService = {
  listRepositories: vi.fn(async () => [repo]),
  getRepositoryDetails: vi.fn(async () => {
    throw new UserFacingError("Repository octo/missing was not found, or the token has no access to it.");
  }),
  getRepositoryReadme: vi.fn(async () => ({ path: "README.md", text: "# Hi", truncated: false })),
  getRecentCommits: vi.fn(async () => [
    { sha: "abcdef1", message: "Add login", author: "Octo", date: "2026-11-29T09:30:00Z", url: "u" },
  ]),
};

let client: Client;

beforeAll(async () => {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await createServer({ github }).connect(serverSide);
  client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(clientSide);
});

afterAll(async () => {
  await client.close();
});

const textOf = (r: Awaited<ReturnType<Client["callTool"]>>) =>
  (r.content as Array<{ type: string; text: string }>)[0].text;

describe("GitHub tools over MCP", () => {
  it("advertises all four read-only GitHub tools", async () => {
    const { tools } = await client.listTools();
    for (const name of ["list_repositories", "get_repository_details", "get_repository_readme", "get_recent_commits"]) {
      const tool = tools.find((t) => t.name === name);
      expect(tool, name).toBeDefined();
      expect(tool?.annotations?.readOnlyHint).toBe(true);
    }
  });

  it("list_repositories applies defaults and returns formatted text", async () => {
    const result = await client.callTool({ name: "list_repositories", arguments: {} });
    expect(result.isError).toBeFalsy();
    expect(github.listRepositories).toHaveBeenCalledWith({ limit: 100, sort: "pushed" });
    expect(textOf(result)).toContain("octo/alpha [public]");
    expect(textOf(result)).not.toMatch(/there may be more/);
  });

  it("list_repositories warns when a full page suggests more repositories exist", async () => {
    const result = await client.callTool({ name: "list_repositories", arguments: { limit: 1 } });
    expect(textOf(result)).toMatch(/Showing the first 1; there may be more/);
  });

  it("get_recent_commits passes validated arguments to the service", async () => {
    const result = await client.callTool({
      name: "get_recent_commits",
      arguments: { owner: "octo", repo: "alpha", limit: 3 },
    });
    expect(github.getRecentCommits).toHaveBeenCalledWith("octo", "alpha", 3);
    expect(textOf(result)).toContain("abcdef1 2026-11-29 Octo: Add login");
  });

  it("rejects path-traversal style owner/repo values before reaching the service", async () => {
    vi.mocked(github.getRepositoryReadme).mockClear();
    for (const args of [
      { owner: "../etc", repo: "alpha" },
      { owner: "octo", repo: ".." },
      { owner: "octo", repo: "alpha?x=1" },
      { owner: "octo/evil", repo: "alpha" },
    ]) {
      const result = await client.callTool({ name: "get_repository_readme", arguments: args }).catch(() => ({ isError: true }));
      expect(result.isError, JSON.stringify(args)).toBe(true);
    }
    expect(github.getRepositoryReadme).not.toHaveBeenCalled();
  });

  it("rejects out-of-range limits", async () => {
    const result = await client
      .callTool({ name: "list_repositories", arguments: { limit: 500 } })
      .catch(() => ({ isError: true }));
    expect(result.isError).toBe(true);
  });

  it("reports service errors as tool errors (isError) with a readable message", async () => {
    const result = await client.callTool({
      name: "get_repository_details",
      arguments: { owner: "octo", repo: "missing" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/octo\/missing was not found/);
  });

  it("the default server reports GitHub as not configured", async () => {
    const [c, s] = InMemoryTransport.createLinkedPair();
    await createServer().connect(s);
    const bare = new Client({ name: "bare", version: "0" });
    await bare.connect(c);
    const result = await bare.callTool({ name: "list_repositories", arguments: {} });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/not configured/i);
    await bare.close();
  });
});

describe("formatters", () => {
  it("formats an empty list", () => {
    expect(formatRepoList([])).toBe("No repositories found.");
    expect(formatCommits([])).toBe("No commits found.");
  });

  it("flags private, fork and archived repositories", () => {
    const text = formatRepoList([{ ...repo, isPrivate: true, isFork: true, isArchived: true }]);
    expect(text).toContain("[private, fork, archived]");
  });
});
