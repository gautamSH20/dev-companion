import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { GithubService } from "../services/githubService.js";
import { formatCommits, formatReadme, formatRepoDetails, formatRepoList } from "./githubFormat.js";
import { OWNER_RE, REPO_RE, isValidRepoName } from "../utils/validation.js";
import { runTool } from "./toolResult.js";

// GitHub-legal characters only. This also keeps path tricks like "../" or "?x=1"
// from ever reaching a URL.
const owner = z
  .string()
  .regex(OWNER_RE, "Invalid GitHub owner name")
  .describe("GitHub username or organization, e.g. 'octocat'");

const repo = z
  .string()
  .regex(REPO_RE, "Invalid repository name")
  .refine(isValidRepoName, "Invalid repository name")
  .describe("Repository name without the owner, e.g. 'hello-world'");

const readOnlyExternal = { readOnlyHint: true, openWorldHint: true } as const;

/** Registers the four read-only GitHub tools. Thin layer: validate, call service, format. */
export function registerGithubTools(server: McpServer, github: GithubService): void {
  server.registerTool(
    "list_repositories",
    {
      title: "List GitHub repositories",
      description:
        "Lists repositories owned by the authenticated GitHub user (public and private), " +
        "most recently pushed first by default. Use it to discover which projects exist " +
        "before asking for details on one.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).default(100).describe("How many repositories to return (1-100)"),
        sort: z
          .enum(["pushed", "updated", "created", "full_name"])
          .default("pushed")
          .describe("Sort order"),
      },
      annotations: readOnlyExternal,
    },
    ({ limit, sort }) =>
      runTool("list_repositories", async () => {
        const repos = await github.listRepositories({ limit, sort });
        const text = formatRepoList(repos);
        if (repos.length < limit) return text;
        // A full page means there may be more. Never cut off silently.
        const hint =
          limit < 100
            ? `Showing the first ${limit}; there may be more. Use a larger limit (max 100).`
            : "Showing the first 100; there may be more (paging is not supported yet).";
        return `${text}\n\n(${hint})`;
      }),
  );

  server.registerTool(
    "get_repository_details",
    {
      title: "Get repository details",
      description:
        "Returns metadata for one GitHub repository: description, topics, language breakdown, " +
        "default branch, stars, open issues, license and key dates. Use it to explain or summarize a project.",
      inputSchema: { owner, repo },
      annotations: readOnlyExternal,
    },
    ({ owner, repo }) =>
      runTool("get_repository_details", async () =>
        formatRepoDetails(await github.getRepositoryDetails(owner, repo)),
      ),
  );

  server.registerTool(
    "get_repository_readme",
    {
      title: "Get repository README",
      description:
        "Returns the README text of a GitHub repository (truncated if very long). " +
        "Use it to learn what a project does and how it is set up.",
      inputSchema: { owner, repo },
      annotations: readOnlyExternal,
    },
    ({ owner, repo }) =>
      runTool("get_repository_readme", async () => formatReadme(await github.getRepositoryReadme(owner, repo))),
  );

  server.registerTool(
    "get_recent_commits",
    {
      title: "Get recent commits",
      description:
        "Returns the most recent commits on a repository's default branch (short SHA, date, author, " +
        "first line of the message). Use it to see what changed recently.",
      inputSchema: {
        owner,
        repo,
        limit: z.number().int().min(1).max(30).default(10).describe("How many commits to return (1-30)"),
      },
      annotations: readOnlyExternal,
    },
    ({ owner, repo, limit }) =>
      runTool("get_recent_commits", async () =>
        formatCommits(await github.getRecentCommits(owner, repo, limit)),
      ),
  );
}
