import { UserFacingError, log, logError } from "../utils/errors.js";

const API_BASE = "https://api.github.com";
const TIMEOUT_MS = 10_000;
export const README_MAX_CHARS = 20_000;

// ---- Shapes we return (small, selected fields; never the raw GitHub JSON) ----

export interface RepoSummary {
  fullName: string;
  description: string | null;
  language: string | null;
  isPrivate: boolean;
  isFork: boolean;
  isArchived: boolean;
  stars: number;
  license: string | null;
  pushedAt: string | null;
  url: string;
}

export interface RepoDetails extends RepoSummary {
  homepage: string | null;
  topics: string[];
  defaultBranch: string;
  forks: number;
  openIssues: number;
  sizeKb: number;
  createdAt: string;
  updatedAt: string;
  /** Top languages as percentages of code, largest first. */
  languages: Array<{ name: string; percent: number }>;
}

export interface Readme {
  path: string;
  text: string;
  truncated: boolean;
}

export interface CommitSummary {
  sha: string;
  message: string;
  author: string;
  date: string | null;
  url: string;
}

export type RepoSort = "pushed" | "updated" | "created" | "full_name";

export interface GithubService {
  listRepositories(opts: { limit: number; sort: RepoSort }): Promise<RepoSummary[]>;
  getRepositoryDetails(owner: string, repo: string): Promise<RepoDetails>;
  getRepositoryReadme(owner: string, repo: string): Promise<Readme>;
  getRecentCommits(owner: string, repo: string, limit: number): Promise<CommitSummary[]>;
}

export interface GithubServiceOptions {
  /** Undefined means "not configured": every call fails with a helpful message. */
  token: string | undefined;
  /** Injected so tests never touch the network. Defaults to the global fetch. */
  fetch?: typeof fetch;
}

// ---- Minimal types for the parts of GitHub's responses we read ----

interface GhRepo {
  full_name: string;
  description: string | null;
  language: string | null;
  private: boolean;
  fork: boolean;
  archived: boolean;
  stargazers_count: number;
  license: { spdx_id: string | null; name: string } | null;
  pushed_at: string | null;
  html_url: string;
  homepage?: string | null;
  topics?: string[];
  default_branch: string;
  forks_count: number;
  open_issues_count: number;
  size: number;
  created_at: string;
  updated_at: string;
}

interface GhReadme {
  path: string;
  content: string;
  encoding: string;
}

interface GhCommit {
  sha: string;
  html_url: string;
  commit: { message: string; author: { name: string; date: string } | null };
  author: { login: string } | null;
}

function toSummary(r: GhRepo): RepoSummary {
  return {
    fullName: r.full_name,
    description: r.description,
    language: r.language,
    isPrivate: r.private,
    isFork: r.fork,
    isArchived: r.archived,
    stars: r.stargazers_count,
    license: r.license?.spdx_id ?? r.license?.name ?? null,
    pushedAt: r.pushed_at,
    url: r.html_url,
  };
}

export function createGithubService(options: GithubServiceOptions): GithubService {
  const { token } = options;
  const fetchFn = options.fetch ?? fetch;

  /** Turn a non-OK GitHub response into a message that is safe to show. */
  function errorFor(res: Response, notFoundMessage: string): UserFacingError {
    const remaining = res.headers.get("x-ratelimit-remaining");
    if ((res.status === 403 || res.status === 429) && remaining === "0") {
      const reset = Number(res.headers.get("x-ratelimit-reset"));
      const when = reset ? ` Resets at ${new Date(reset * 1000).toISOString()}.` : "";
      return new UserFacingError(`GitHub rate limit reached.${when}`);
    }
    switch (res.status) {
      case 401:
        return new UserFacingError(
          "GitHub rejected the token (invalid or expired). Create a new token and update GITHUB_TOKEN in .env.",
        );
      case 403:
        return new UserFacingError(
          "GitHub denied access. The token may lack the read permissions (Metadata, Contents) for this repository.",
        );
      case 404:
        return new UserFacingError(notFoundMessage);
      default:
        return new UserFacingError(`GitHub returned an unexpected error (HTTP ${res.status}).`);
    }
  }

  async function request<T>(
    path: string,
    opts: { query?: Record<string, string | number>; notFound?: string } = {},
  ): Promise<T> {
    if (!token) {
      throw new UserFacingError(
        "GitHub is not configured. Put GITHUB_TOKEN in the .env file in the Dev Companion folder, then restart the server.",
      );
    }

    const url = new URL(API_BASE + path);
    for (const [key, value] of Object.entries(opts.query ?? {})) {
      url.searchParams.set(key, String(value));
    }

    let res: Response;
    try {
      res = await fetchFn(url, {
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "dev-companion",
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
      logError(`GitHub request to ${path} (${timedOut ? "timeout" : "network error"})`, err);
      throw new UserFacingError(
        timedOut
          ? "GitHub did not respond in time. Try again in a moment."
          : "Could not reach GitHub. Check the network connection and try again.",
      );
    }

    if (!res.ok) {
      log(`GitHub responded with HTTP ${res.status} for ${path}`);
      throw errorFor(res, opts.notFound ?? "Not found on GitHub, or the token has no access to it.");
    }
    return (await res.json()) as T;
  }

  const repoPath = (owner: string, repo: string) =>
    `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
  const repoNotFound = (owner: string, repo: string) =>
    `Repository ${owner}/${repo} was not found, or the token has no access to it.`;

  return {
    async listRepositories({ limit, sort }) {
      const repos = await request<GhRepo[]>("/user/repos", {
        query: { per_page: limit, sort, affiliation: "owner" },
      });
      return repos.map(toSummary);
    },

    async getRepositoryDetails(owner, repo) {
      const notFound = repoNotFound(owner, repo);
      const [r, langs] = await Promise.all([
        request<GhRepo>(repoPath(owner, repo), { notFound }),
        request<Record<string, number>>(`${repoPath(owner, repo)}/languages`, { notFound }),
      ]);
      const total = Object.values(langs).reduce((a, b) => a + b, 0);
      const languages = Object.entries(langs)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([name, bytes]) => ({ name, percent: Math.round((bytes / total) * 1000) / 10 }));

      return {
        ...toSummary(r),
        homepage: r.homepage || null,
        topics: r.topics ?? [],
        defaultBranch: r.default_branch,
        forks: r.forks_count,
        openIssues: r.open_issues_count,
        sizeKb: r.size,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        languages,
      };
    },

    async getRepositoryReadme(owner, repo) {
      const data = await request<GhReadme>(`${repoPath(owner, repo)}/readme`, {
        notFound: `No README found for ${owner}/${repo}, or the repository is not accessible.`,
      });
      if (data.encoding !== "base64") {
        throw new UserFacingError("GitHub returned the README in an unsupported encoding.");
      }
      const full = Buffer.from(data.content, "base64").toString("utf8");
      const truncated = full.length > README_MAX_CHARS;
      return { path: data.path, text: truncated ? full.slice(0, README_MAX_CHARS) : full, truncated };
    },

    async getRecentCommits(owner, repo, limit) {
      const commits = await request<GhCommit[]>(`${repoPath(owner, repo)}/commits`, {
        query: { per_page: limit },
        notFound: repoNotFound(owner, repo),
      });
      return commits.map((c) => ({
        sha: c.sha.slice(0, 7),
        message: c.commit.message.split("\n")[0] ?? "",
        author: c.commit.author?.name ?? c.author?.login ?? "unknown",
        date: c.commit.author?.date ?? null,
        url: c.html_url,
      }));
    },
  };
}
