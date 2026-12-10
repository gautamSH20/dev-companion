import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { createGithubService, README_MAX_CHARS } from "../src/services/githubService.js";
import { UserFacingError } from "../src/utils/errors.js";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/github/${name}.json`, import.meta.url), "utf8"));

const TOKEN = "test-token-SECRET-123";

interface Call {
  url: URL;
  headers: Record<string, string>;
}

/** A fake fetch: returns canned JSON for the first route whose path matches. */
function fakeFetch(routes: Record<string, { status?: number; body?: unknown; headers?: Record<string, string> }>) {
  const calls: Call[] = [];
  const impl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, headers: init?.headers as Record<string, string> });
    const route = routes[url.pathname];
    if (!route) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(route.body ?? {}), {
      status: route.status ?? 200,
      headers: route.headers,
    });
  }) as typeof fetch;
  return { impl, calls };
}

describe("githubService", () => {
  it("lists repositories with selected fields only and sends auth headers", async () => {
    const { impl, calls } = fakeFetch({ "/user/repos": { body: fixture("repos") } });
    const svc = createGithubService({ token: TOKEN, fetch: impl });

    const repos = await svc.listRepositories({ limit: 5, sort: "pushed" });

    expect(repos).toHaveLength(2);
    expect(repos[0]).toEqual({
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
    });
    expect(repos[1].isPrivate).toBe(true);
    expect(repos[1].license).toBeNull();
    expect(JSON.stringify(repos)).not.toContain("unused-noise-field");

    expect(calls[0].url.searchParams.get("per_page")).toBe("5");
    expect(calls[0].url.searchParams.get("sort")).toBe("pushed");
    expect(calls[0].url.searchParams.get("affiliation")).toBe("owner");
    expect(calls[0].headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].headers.Accept).toBe("application/vnd.github+json");
    expect(calls[0].headers["User-Agent"]).toBe("dev-companion");
  });

  it("returns repository details with language percentages", async () => {
    const { impl } = fakeFetch({
      "/repos/octo/alpha": { body: fixture("repos")[0] },
      "/repos/octo/alpha/languages": { body: fixture("languages") },
    });
    const svc = createGithubService({ token: TOKEN, fetch: impl });

    const d = await svc.getRepositoryDetails("octo", "alpha");

    expect(d.topics).toEqual(["mcp", "node"]);
    expect(d.defaultBranch).toBe("main");
    expect(d.openIssues).toBe(3);
    expect(d.languages).toEqual([
      { name: "TypeScript", percent: 75 },
      { name: "JavaScript", percent: 20 },
      { name: "CSS", percent: 5 },
    ]);
  });

  it("decodes the README from base64", async () => {
    const content = Buffer.from("# Hello\n\nUnicode: café").toString("base64");
    const { impl } = fakeFetch({
      "/repos/octo/alpha/readme": { body: { path: "README.md", content, encoding: "base64" } },
    });
    const svc = createGithubService({ token: TOKEN, fetch: impl });

    const readme = await svc.getRepositoryReadme("octo", "alpha");

    expect(readme).toEqual({ path: "README.md", text: "# Hello\n\nUnicode: café", truncated: false });
  });

  it("truncates a very large README", async () => {
    const content = Buffer.from("x".repeat(README_MAX_CHARS + 500)).toString("base64");
    const { impl } = fakeFetch({
      "/repos/octo/alpha/readme": { body: { path: "README.md", content, encoding: "base64" } },
    });
    const readme = await createGithubService({ token: TOKEN, fetch: impl }).getRepositoryReadme("octo", "alpha");

    expect(readme.truncated).toBe(true);
    expect(readme.text).toHaveLength(README_MAX_CHARS);
  });

  it("returns commits with short sha and first message line", async () => {
    const { impl, calls } = fakeFetch({ "/repos/octo/alpha/commits": { body: fixture("commits") } });
    const commits = await createGithubService({ token: TOKEN, fetch: impl }).getRecentCommits("octo", "alpha", 2);

    expect(commits[0]).toMatchObject({ sha: "abcdef1", message: "Add login flow", author: "Octo Cat" });
    expect(commits[1]).toMatchObject({ sha: "1234567", message: "Fix typo", author: "unknown", date: null });
    expect(calls[0].url.searchParams.get("per_page")).toBe("2");
  });
});

describe("githubService errors", () => {
  const call = (svc: ReturnType<typeof createGithubService>) => svc.getRepositoryDetails("octo", "nope");

  it("reports a missing token without making a request", async () => {
    const { impl, calls } = fakeFetch({});
    const svc = createGithubService({ token: undefined, fetch: impl });

    await expect(svc.listRepositories({ limit: 1, sort: "pushed" })).rejects.toThrow(/not configured/i);
    expect(calls).toHaveLength(0);
  });

  it("maps 404 to a friendly not-found message", async () => {
    const { impl } = fakeFetch({});
    const err = await call(createGithubService({ token: TOKEN, fetch: impl })).catch((e) => e);
    expect(err).toBeInstanceOf(UserFacingError);
    expect(err.message).toMatch(/octo\/nope was not found/);
  });

  it("maps 401 to an invalid-token message", async () => {
    const { impl } = fakeFetch({
      "/repos/octo/nope": { status: 401 },
      "/repos/octo/nope/languages": { status: 401 },
    });
    await expect(call(createGithubService({ token: TOKEN, fetch: impl }))).rejects.toThrow(/rejected the token/i);
  });

  it("maps an exhausted rate limit to a message with the reset time", async () => {
    const headers = { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000000" };
    const { impl } = fakeFetch({
      "/repos/octo/nope": { status: 403, headers },
      "/repos/octo/nope/languages": { status: 403, headers },
    });
    await expect(call(createGithubService({ token: TOKEN, fetch: impl }))).rejects.toThrow(
      /rate limit.*2027-01-15T08:00:00\.000Z/i,
    );
  });

  it("maps a plain 403 to a permissions message", async () => {
    const { impl } = fakeFetch({
      "/repos/octo/nope": { status: 403 },
      "/repos/octo/nope/languages": { status: 403 },
    });
    await expect(call(createGithubService({ token: TOKEN, fetch: impl }))).rejects.toThrow(/denied access/i);
  });

  it("maps network failures and never leaks the token", async () => {
    const failing = (async () => {
      throw new Error(`connect ECONNREFUSED while sending Bearer ${TOKEN}`);
    }) as typeof fetch;
    const err = await call(createGithubService({ token: TOKEN, fetch: failing })).catch((e) => e);

    expect(err).toBeInstanceOf(UserFacingError);
    expect(err.message).toMatch(/could not reach github/i);
    expect(err.message).not.toContain(TOKEN);
  });

  it("maps a timeout to a timeout message", async () => {
    const timeout = (async () => {
      throw new DOMException("timed out", "TimeoutError");
    }) as typeof fetch;
    await expect(call(createGithubService({ token: TOKEN, fetch: timeout }))).rejects.toThrow(/did not respond/i);
  });

  it("never includes the token in any error message", async () => {
    for (const status of [401, 403, 404, 500]) {
      const { impl } = fakeFetch({
        "/repos/octo/nope": { status },
        "/repos/octo/nope/languages": { status },
      });
      const err = await call(createGithubService({ token: TOKEN, fetch: impl })).catch((e) => e);
      expect(String(err.message)).not.toContain(TOKEN);
    }
  });
});
