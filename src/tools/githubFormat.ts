import type { CommitSummary, Readme, RepoDetails, RepoSummary } from "../services/githubService.js";

/** Text formatters: compact output the model can read cheaply.
 *  Kept separate from the tool registrations so they are easy to test. */

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "unknown");

export function formatRepoList(repos: RepoSummary[]): string {
  if (repos.length === 0) return "No repositories found.";
  const lines = repos.map((r) => {
    const flags = [r.isPrivate ? "private" : "public", r.isFork ? "fork" : "", r.isArchived ? "archived" : ""]
      .filter(Boolean)
      .join(", ");
    return [
      `- ${r.fullName} [${flags}]`,
      `  ${r.description ?? "(no description)"}`,
      `  language: ${r.language ?? "n/a"} | stars: ${r.stars} | last push: ${day(r.pushedAt)}`,
    ].join("\n");
  });
  return `${repos.length} repositories:\n${lines.join("\n")}`;
}

export function formatRepoDetails(r: RepoDetails): string {
  return [
    `${r.fullName} (${r.isPrivate ? "private" : "public"}${r.isFork ? ", fork" : ""}${r.isArchived ? ", archived" : ""})`,
    `Description: ${r.description ?? "(none)"}`,
    `URL: ${r.url}`,
    r.homepage ? `Homepage: ${r.homepage}` : null,
    `Default branch: ${r.defaultBranch}`,
    `Topics: ${r.topics.length ? r.topics.join(", ") : "(none)"}`,
    `Languages: ${r.languages.length ? r.languages.map((l) => `${l.name} ${l.percent}%`).join(", ") : "n/a"}`,
    `Stars: ${r.stars} | Forks: ${r.forks} | Open issues: ${r.openIssues} | Size: ${r.sizeKb} KB`,
    `License: ${r.license ?? "none"}`,
    `Created: ${day(r.createdAt)} | Last push: ${day(r.pushedAt)} | Updated: ${day(r.updatedAt)}`,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

export function formatReadme(readme: Readme): string {
  const note = readme.truncated ? "\n\n[README truncated: size limit reached]" : "";
  return `README (${readme.path}):\n\n${readme.text}${note}`;
}

export function formatCommits(commits: CommitSummary[]): string {
  if (commits.length === 0) return "No commits found.";
  return commits.map((c) => `${c.sha} ${day(c.date)} ${c.author}: ${c.message}`).join("\n");
}
