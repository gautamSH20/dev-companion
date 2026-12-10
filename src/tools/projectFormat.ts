import type { Note } from "../services/noteService.js";
import type { Project, ProjectOverview } from "../services/projectService.js";
import type { FileContent, SearchResult } from "../services/projectFiles.js";

const day = (iso: string) => iso.slice(0, 10);

export function formatProjectLine(p: Project): string {
  return [
    `- [${p.id}] ${p.name}`,
    p.description ? `  ${p.description}` : null,
    `  folder: ${p.localPath ?? "(none)"}`,
    p.githubUrl ? `  github: ${p.githubUrl}` : null,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");
}

export function formatProjectList(projects: Project[]): string {
  if (projects.length === 0) {
    return "No projects are registered yet. Use register_project with a folder path to add one.";
  }
  return `${projects.length} registered project(s):\n${projects.map(formatProjectLine).join("\n")}`;
}

export function formatRegistered(project: Project, created: boolean): string {
  return `${created ? "Registered" : "Updated existing"} project:\n${formatProjectLine(project)}`;
}

export function formatOverview(o: ProjectOverview, recentNotes: Note[] = [], totalNotes = 0): string {
  const p = o.project;
  const notes =
    totalNotes === 0
      ? ["", "Development notes: none linked to this project yet."]
      : [
          "",
          `Development notes (${recentNotes.length} most recent of ${totalNotes}; use get_development_note for full text):`,
          ...recentNotes.map((n) => `- [${n.id}] ${n.title} (updated ${n.updatedAt.slice(0, 10)})`),
        ];
  return [
    `Project: ${p.name} (id ${p.id})`,
    `Description: ${p.description ?? "(none)"}`,
    `Folder: ${p.localPath ?? "(none)"}`,
    `GitHub: ${p.githubUrl ?? "(not linked)"}`,
    `Registered: ${day(p.createdAt)} | Updated: ${day(p.updatedAt)}`,
    "",
    `Documentation files: ${o.docs.length ? o.docs.join(", ") : "(none found)"}`,
    "",
    "Structure (2 levels; secrets, .git, node_modules and build output are hidden):",
    ...o.tree,
    ...(o.treeTruncated ? ["... (listing truncated)"] : []),
    ...notes,
  ].join("\n");
}

export function formatSearch(query: string, projectName: string, r: SearchResult): string {
  if (r.hits.length === 0) {
    return `No matches for "${query}" in ${projectName} (${r.filesScanned} files scanned).`;
  }
  const lines = r.hits.map((h) => `${h.path}:${h.line}: ${h.text}`);
  const note = r.truncated ? "\n\n(Results truncated: a search limit was reached. Narrow the query.)" : "";
  return `${r.hits.length} match(es) for "${query}" in ${projectName} (${r.filesScanned} files scanned):\n${lines.join("\n")}${note}`;
}

export function formatFile(f: FileContent): string {
  return `File: ${f.path} (${f.bytes} bytes)\n\n${f.text}`;
}
